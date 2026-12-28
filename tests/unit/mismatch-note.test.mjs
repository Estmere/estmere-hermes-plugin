// Dec 21 case 2: the agent's write dropped one wrapped word from the preview's text. The plugin rightly drew no card and left the native one; the gateway
// then refused the approved write (change_set_mismatch). 0.1.16 says so above the composer, in red, and still draws, claims and answers nothing for it.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { createStore } from '../../src/features/qbo-change-sets/store.js'
import { fakeConnection, filtered, fixture, nativeCommand, realEvent, wire } from './helpers.mjs'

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

const NOTE = 'This QuickBooks approval does not match the preview the agent made, so QuickBooks will refuse it. Reject it and ask the agent to resend the preview exactly.'
const exact = filtered(nativeCommand('je-edit'))
// The same text with one wrapped word dropped (case 2 dropped "Tech" before "(id 306)"; here "Shipping" before "Expense (id 62)"). Fake fixture data only.
const dropped = exact.replace(' 1* 6120 Shipping Expense (id 62)', ' 1* 6120 Expense (id 62)')
const setup = command => {
  const conn = fakeConnection('a', { s: [{ command, request_id: 'req-1' }], t: [{ command, request_id: 'req-2' }] })
  const store = createStore({ clearTimer: () => {}, request: wire(conn).request, routes: async () => [], setTimer: () => 1 })

  return { conn, store }
}
const render = (store, sessionId) => {
  const view = ui.composerTopView(store, () => ({ sessionId }))
  const tree = walk(view())

  return { tree, text: tree.text.join(' ') }
}

describe('a QuickBooks approval whose text is not the preview\'s (0.1.16)', () => {
  it('shows the red note, draws no card, hides the native card behind the Reject-only fail-safe panel and answers nothing', async () => {
    assert.notEqual(dropped, exact, 'the fixture really drops a word')

    const { conn, store } = setup(dropped)

    store.ingest({ ...realEvent('je-edit'), session_id: 's' })
    await store.sweep('s')

    const { tree, text } = render(store, 's')

    assert.deepEqual(store.cardsFor('s'), [])
    assert.deepEqual(store.mismatchesFor('s'), ['req-1'])
    assert.ok(text.includes(NOTE))
    assert.ok(tree.nodes.some(n => 'data-estmere-changeset-mismatch' in n.props && n.props.role === 'alert' && /#b91c1c|#fca5a5/.test(n.props.style.color)), 'red, like the fingerprint warning')
    assert.ok(!tree.nodes.some(n => 'data-estmere-changeset' in n.props), 'no approvable card')
    // Changed for the fail safe (Dec 28): this used to be [] ("the native card is not hidden"). The native card of a QuickBooks write is never the approval
    // now: it stays hidden and the Reject-only panel stands in.
    assert.deepEqual(store.claimed(), [{ requestId: 'req-1', sessionId: 's' }], 'the native card is hidden')
    assert.deepEqual(store.failSafeFor('s').map(e => [e.requestId, e.phase]), [['req-1', 'blocked']])
    assert.ok(text.includes('can’t be approved here'), 'the fail-safe panel')
    assert.ok(!tree.nodes.some(n => n.props['data-action'] === 'approve' || n.props['data-action'] === 'show-native'), 'no Approve, no way to the plain card')
    assert.ok(tree.nodes.some(n => n.props['data-action'] === 'fail-safe-reject'), 'Reject only')
    assert.equal(conn.calls.filter(c => c.method === 'approval.respond').length, 0)
  })

  it('no preview in that chat: nothing new is shown (the plain card is the whole story)', async () => {
    const { store } = setup(dropped)

    store.ingest({ ...realEvent('je-edit'), session_id: 's' }) // a preview in chat s only
    await store.sweep('t')
    assert.deepEqual(store.mismatchesFor('t'), [])
    assert.ok(!render(store, 't').text.includes(NOTE))
  })

  it('the exact text still draws the card, with no note', async () => {
    const { store } = setup(exact)

    store.ingest({ ...realEvent('je-edit'), session_id: 's' })
    await store.sweep('s')
    assert.deepEqual(store.cardsFor('s').map(c => c.requestId), ['req-1'])
    assert.deepEqual(store.mismatchesFor('s'), [])
    assert.ok(!render(store, 's').text.includes(NOTE))
  })
})
