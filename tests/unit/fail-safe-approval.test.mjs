// Fail safe (Dec 28): every QuickBooks write is approved with arguments exactly {preview_id, fingerprint}, so Hermes's native approval card never shows the
// change and must never stand in as the approval. A write approval the plugin can vouch for gets the Ledger card (approved only by a click on its Approve);
// one it cannot gets a panel whose only answer is Reject, and its native card stays hidden past GRACE_MS.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { fingerprintOf, previewFromEvent } from '../../src/features/qbo-change-sets/model.js'
import { createStore, GRACE_MS } from '../../src/features/qbo-change-sets/store.js'
import { fakeConnection, filtered, fixture, id, nativeCommand, previewEvent, wire } from './helpers.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const src = join(here, '../../src/features/qbo-change-sets')
const shim = `export const createElement = (type, props, ...children) => ({ type, props: { ...(props || {}), children: children.flat(Infinity) } })
export const useState = init => [typeof init === 'function' ? init() : init, () => {}]
export const useEffect = () => {}
export const useSyncExternalStore = (_s, snap) => snap()`
const asUrl = text => `data:text/javascript;base64,${Buffer.from(text).toString('base64')}`
const ui = await import(asUrl(readFileSync(join(src, 'ui.js'), 'utf8')
  .replace("from 'react'", `from '${asUrl(shim)}'`)
  .replace("from './model.js'", `from '${pathToFileURL(join(src, 'model.js')).href}'`)))

function walk(node, out = { nodes: [], text: [] }) {
  if (node === null || node === undefined || node === false || node === true) return out
  if (Array.isArray(node)) { node.forEach(n => walk(n, out)); return out }
  if (typeof node !== 'object') { out.text.push(String(node)); return out }
  if (typeof node.type === 'function') return walk(node.type(node.props), out)
  out.nodes.push(node)
  walk(node.props.children, out)
  return out
}

const render = (store, sessionId) => {
  const tree = walk(ui.composerTopView(store, () => ({ sessionId }))())

  return { actions: tree.nodes.map(n => n.props['data-action']).filter(Boolean), text: tree.text.join(' '), tree }
}

/** The plain card Hermes shows for a write called with these arguments (the real je-edit card, its verbatim block dropped, its Arguments replaced). */
function command(args) {
  const real = nativeCommand('je-edit')
  const head = real.slice(0, real.indexOf('QUICKBOOKS CHANGE SET'))
  const tech = real.slice(real.indexOf('── Technical details'), real.indexOf('Arguments:\n{\n') + 'Arguments:\n{\n'.length)
  const lines = Object.entries(args).map(([k, v], i, all) => `  "${k}": ${JSON.stringify(v)}${i < all.length - 1 ? ',' : ''}`)

  return filtered(`${head}\n  Also sent: preview_id, fingerprint\n\n${tech}${lines.join('\n')}\n}`)
}

/** A synthetic preview of a fixture, its change_set padded with trailing spaces to `length` (the gateway's text and drawing are otherwise untouched). */
function synthetic(name, length, previewId) {
  const fx = fixture(name)
  const text = length ? fx.change_set + ' '.repeat(length - fx.change_set.length) : fx.change_set
  const pid = previewId ?? fx.preview_id

  return { event: { ...previewEvent(pid, { ...fx, change_set: text }), session_id: 's' }, fp: fx.fingerprint || fingerprintOf(text), pid, text }
}

const canDraw = w => ui.assess(ui.cardOf(w)).ok
const responds = conn => conn.calls.filter(c => c.method === 'approval.respond').map(c => c.params)

function setup(rows, { events, ...opts } = {}) {
  const conn = fakeConnection('a', { s: rows }, events ? { events } : {})
  const clock = { t: 1_000_000 }
  const store = createStore({ ...wire(conn), canDraw, clearTimer: () => {}, later: () => {}, now: () => clock.t, setTimer: () => 1, ...opts })

  return { clock, conn, store }
}

const hidden = (store, rid) => store.claimed().some(c => c.sessionId === 's' && c.requestId === rid)

describe('fingerprint-form approvals draw the Ledger card at every length', () => {
  const cases = [
    ['customer-rename', 0],
    ['je-create-edges', 1200],
    ['je-edit', 2128],
    ['je-remove-all', 3000],
    ['je-remove-all', 3001],
    ['rows-bundles/bundle-10', 0]
  ]

  for (const [name, length] of cases) {
    it(`${name}${length ? ` padded to ${length} chars` : ''}: drawn, native hidden, answered only on the explicit Approve click`, async () => {
      const p = synthetic(name, length)

      if (length) assert.equal(p.text.length, length)
      assert.ok(canDraw(previewFromEvent(p.event).wire), 'the padded preview still draws')

      const rid = `req-${length || name.length}`
      const { conn, store } = setup([{ command: command({ preview_id: p.pid, fingerprint: p.fp }), request_id: rid }])

      store.ingest(p.event)
      await store.sweep('s')
      assert.deepEqual(store.cardsFor('s').map(c => [c.previewId, c.requestId]), [[p.pid, rid]])
      assert.deepEqual(store.failSafeFor('s'), [], 'no fail-safe panel: the card vouches for it')
      assert.ok(hidden(store, rid), 'the native card is hidden')
      assert.deepEqual(responds(conn), [], 'nothing is answered before the click')
      assert.equal(await store.decide(p.pid, 'once', rid), true)
      assert.deepEqual(responds(conn), [{ all: false, choice: 'once', request_id: rid, session_id: 's' }], 'Approve answers exactly the card\'s request')
      store.dispose()
    })
  }
})

describe('the fail-safe panel: no Ledger approve, native hidden past GRACE_MS, Reject only on click', () => {
  it('a mismatched fingerprint', async () => {
    const p = synthetic('je-edit')
    const { clock, conn, store } = setup([{ command: command({ preview_id: p.pid, fingerprint: '1'.repeat(12) }), request_id: 'req-bad' }])

    store.ingest(p.event)
    await store.sweep('s')
    assert.deepEqual(store.cardsFor('s'), [])
    assert.deepEqual(store.failSafeFor('s').map(e => [e.requestId, e.phase, e.status]), [['req-bad', 'blocked', 'idle']])
    clock.t += GRACE_MS + 1
    assert.ok(hidden(store, 'req-bad'), 'still hidden past GRACE_MS')
    assert.equal(await store.decide(p.pid, 'once', 'req-bad'), false, 'no Ledger approve')

    const view = render(store, 's')

    assert.deepEqual(view.actions, ['fail-safe-reject'], 'one button: Reject')
    assert.ok(view.text.includes(ui.FAIL_SAFE_TEXT))
    assert.deepEqual(responds(conn), [])
    assert.equal(await store.rejectUnvouched('s', 'req-bad'), true)

    const last = conn.calls.slice(-2).map(c => c.method)

    assert.deepEqual(last, ['approval.pending', 'approval.respond'], 'a fresh look right before answering')
    assert.deepEqual(responds(conn), [{ all: false, choice: 'deny', request_id: 'req-bad', session_id: 's' }])
    assert.deepEqual(store.failSafeFor('s').map(e => [e.requestId, e.phase, e.status]), [['req-bad', 'settled', 'rejected']])
    assert.equal(await store.rejectUnvouched('s', 'req-bad'), false, 'never answered twice')
    assert.equal(responds(conn).length, 1)
    store.dispose()
  })

  it('a preview_id never seen, even after recovery reads the chat\'s replay', async () => {
    const p = synthetic('je-edit')
    const unseen = id(77)
    const frame = { payload: p.event.payload, seq: 1, session_id: 's', type: 'tool.complete' }
    const { clock, conn, store } = setup([{ command: command({ preview_id: unseen, fingerprint: p.fp }), request_id: 'req-u' }], { events: { s: [frame] } })

    await store.sweep('s')
    assert.ok(conn.calls.some(c => c.method === 'session.events.since'), 'recovery looked')
    assert.deepEqual(store.cardsFor('s'), [])
    assert.deepEqual(store.failSafeFor('s').map(e => [e.requestId, e.phase]), [['req-u', 'blocked']])
    clock.t += GRACE_MS + 1
    await store.sweep('s')
    assert.ok(hidden(store, 'req-u'))
    assert.deepEqual(responds(conn), [])
    store.dispose()
  })

  it('stale: the approval no longer matches at answer time; the card answers nothing and the panel stands in', async () => {
    const p = synthetic('je-edit')
    const { conn, store } = setup([{ command: command({ preview_id: p.pid, fingerprint: p.fp }), request_id: 'req-s' }])

    store.ingest(p.event)
    await store.sweep('s')
    assert.equal(store.cardsFor('s').length, 1)
    conn.state.chats.s[0] = { command: command({ preview_id: p.pid, fingerprint: '2'.repeat(12) }), request_id: 'req-s' }
    assert.equal(await store.decide(p.pid, 'once', 'req-s'), true)
    assert.deepEqual(responds(conn), [], 'not answered')
    assert.equal(store.statusOf(p.pid).kind, 'failed')
    assert.deepEqual(store.cardsFor('s'), [], 'the stale card is not drawn')
    assert.equal(await store.decide(p.pid, 'once', 'req-s'), false, 'and cannot approve again')
    assert.deepEqual(store.failSafeFor('s').map(e => [e.requestId, e.phase]), [['req-s', 'blocked']])
    assert.ok(hidden(store, 'req-s'))
    await store.sweep('s')
    assert.deepEqual(store.failSafeFor('s').map(e => [e.requestId, e.phase]), [['req-s', 'blocked']], 'the next pass agrees')
    assert.deepEqual(render(store, 's').actions, ['fail-safe-reject'])
    store.dispose()
  })

  it('stale: the approval is gone at answer time; Reject looks again and answers nothing', async () => {
    const p = synthetic('je-edit')
    const { conn, store } = setup([{ command: command({ preview_id: p.pid, fingerprint: p.fp }), request_id: 'req-g' }])

    store.ingest(p.event)
    await store.sweep('s')
    conn.state.chats.s.length = 0
    await store.decide(p.pid, 'once', 'req-g')
    assert.deepEqual(store.failSafeFor('s').map(e => [e.requestId, e.phase]), [['req-g', 'blocked']])
    assert.equal(await store.rejectUnvouched('s', 'req-g'), true)
    assert.deepEqual(responds(conn), [], 'nothing pending: nothing answered')
    assert.match(store.failSafeFor('s')[0].error, /no longer waiting/)
    await store.sweep('s')
    assert.deepEqual(store.failSafeFor('s'), [])
    assert.deepEqual(store.claimed(), [], 'gone from the pending list: nothing left to hide')
    store.dispose()
  })

  it('no preview at all in the chat: "preparing" first (no buttons), then Reject only, sent only on the click', async () => {
    const rid = 'req-n'
    const cmd = command({ preview_id: id(5), fingerprint: 'abcdef012345' })
    const { clock, conn, store } = setup([{ command: cmd, request_id: rid }])

    store.asked({ payload: { command: cmd, request_id: rid }, session_id: 's', type: 'approval.request' })
    assert.deepEqual(store.failSafeFor('s').map(e => [e.requestId, e.phase]), [[rid, 'preparing']])
    assert.ok(hidden(store, rid), 'hidden at once')
    assert.deepEqual(render(store, 's').actions, [], 'the placeholder offers nothing, not the plain card')
    assert.equal(await store.rejectUnvouched('s', rid), false, 'not while preparing')
    await store.sweep('s')
    clock.t += GRACE_MS + 1
    assert.deepEqual(store.failSafeFor('s').map(e => [e.requestId, e.phase]), [[rid, 'blocked']])
    assert.ok(hidden(store, rid), 'still hidden past GRACE_MS')
    assert.deepEqual(responds(conn), [])
    assert.equal(await store.rejectUnvouched('s', rid), true)
    assert.deepEqual(responds(conn), [{ all: false, choice: 'deny', request_id: rid, session_id: 's' }])
    assert.ok(!hidden(store, rid), 'answered: nothing left to hide')
    store.dispose()
  })

  it('a preview the card cannot draw (canDraw false) is a fail-safe, not a mismatch', async () => {
    const p = synthetic('je-edit')
    const { conn, store } = setup([{ command: command({ preview_id: p.pid, fingerprint: p.fp }), request_id: 'req-d' }], { canDraw: () => false })

    store.ingest(p.event)
    await store.sweep('s')
    assert.deepEqual(store.cardsFor('s'), [])
    assert.deepEqual(store.mismatchesFor('s'), [])
    assert.deepEqual(store.failSafeFor('s').map(e => [e.requestId, e.phase]), [['req-d', 'blocked']])
    assert.equal(await store.decide(p.pid, 'once', 'req-d'), false)
    assert.deepEqual(responds(conn), [])
    store.dispose()
  })

  it('the old text form (change_set in Arguments) that cannot be drawn gets the same panel', async () => {
    const text = filtered(nativeCommand('je-edit'))
    const p = synthetic('je-edit')
    const a = setup([{ command: text, request_id: 'req-t' }]) // no preview in the chat

    await a.store.sweep('s')
    assert.deepEqual(a.store.failSafeFor('s').map(e => [e.requestId, e.phase]), [['req-t', 'blocked']])
    assert.deepEqual(render(a.store, 's').actions, ['fail-safe-reject'])
    a.store.dispose()

    const b = setup([{ command: text, request_id: 'req-t' }], { canDraw: () => false })

    b.store.ingest(p.event)
    await b.store.sweep('s')
    assert.deepEqual(b.store.failSafeFor('s').map(e => [e.requestId, e.phase]), [['req-t', 'blocked']])
    b.store.dispose()
  })

  it('no route to the chat any more: says so, offers no button, claims nothing was approved, keeps the native card hidden', async () => {
    const p = synthetic('je-edit')
    const { clock, conn, store } = setup([{ command: command({ preview_id: p.pid, fingerprint: p.fp }), request_id: 'req-r' }])

    store.ingest(p.event)
    await store.sweep('s')
    delete conn.state.chats.s
    clock.t += 10
    await store.sweep('s')
    assert.deepEqual(store.cardsFor('s'), [])
    assert.deepEqual(store.failSafeFor('s').map(e => [e.requestId, e.phase]), [['req-r', 'unreachable']])
    assert.ok(hidden(store, 'req-r'))
    assert.equal(await store.rejectUnvouched('s', 'req-r'), false)
    assert.equal(await store.decide(p.pid, 'once', 'req-r'), false)

    const view = render(store, 's')

    assert.deepEqual(view.actions, [])
    assert.ok(view.text.includes(ui.UNREACHABLE_TEXT))
    assert.ok(view.text.includes('Nothing has been approved') && !/Approved|approved ✓/.test(view.text), 'never claims an approval')
    assert.deepEqual(responds(conn), [])
    store.dispose()
  })

  it('any other approval is untouched', async () => {
    const { store } = setup([{ command: 'rm -rf /tmp/x', request_id: 'req-o' }])

    store.asked({ payload: { command: 'rm -rf /tmp/x', request_id: 'req-o' }, session_id: 's', type: 'approval.request' })
    await store.sweep('s')
    assert.deepEqual(store.claimed(), [])
    assert.deepEqual(store.failSafeFor('s'), [])
    store.dispose()
  })
})

describe('retry after a reject', () => {
  it('a new preview + new approval for the same change draws a fresh card bound to the new request; the old one is never answered twice', async () => {
    const p1 = synthetic('je-edit')
    const { conn, store } = setup([{ command: command({ preview_id: p1.pid, fingerprint: '3'.repeat(12) }), request_id: 'req-1' }])

    store.ingest(p1.event)
    await store.sweep('s')
    assert.equal(await store.rejectUnvouched('s', 'req-1'), true)
    assert.deepEqual(responds(conn).map(r => [r.request_id, r.choice]), [['req-1', 'deny']])

    const p2 = synthetic('je-edit', 0, id(42)) // Estie previewed the same change again: same text, a new preview_id

    conn.state.chats.s.push({ command: command({ preview_id: p2.pid, fingerprint: p2.fp }), request_id: 'req-2' })
    store.ingest(p2.event)
    await store.sweep('s')
    assert.deepEqual(store.cardsFor('s').map(c => [c.previewId, c.requestId]), [[p2.pid, 'req-2']])
    assert.deepEqual(store.failSafeFor('s').filter(e => e.phase !== 'settled'), [])
    assert.equal(await store.decide(p2.pid, 'once', 'req-1'), false, 'the old request id is not this card\'s')
    assert.equal(await store.rejectUnvouched('s', 'req-1'), false)
    assert.equal(await store.decide(p2.pid, 'once', 'req-2'), true)
    assert.deepEqual(responds(conn).map(r => [r.request_id, r.choice]), [['req-1', 'deny'], ['req-2', 'once']])
    store.dispose()
  })
})
