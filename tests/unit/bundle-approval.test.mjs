// Review of c141258 (P1-2): a bundle's text holds each set's own card text verbatim, so an approval for the WHOLE bundle "contains" a single set's text too.
// When the bundle preview is not in the store, that set's preview must not be drawn over the bundle's approval (its Approve would approve all 115 changes):
// the preview_id the write call names decides, even with one match, and it is checked again right before answering.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { createStore } from '../../src/features/qbo-change-sets/store.js'
import { fakeConnection, fixture, id, previewEvent } from './helpers.mjs'

const noTimer = { clearTimer: () => {}, setTimer: () => 1 }
const inSession = (event, sid) => ({ ...event, session_id: sid })
const mk = conn => createStore({ request: (_route, method, params) => conn.request(method, params), routes: async () => [], ...noTimer })
/** The approval text the member runtime shows for a QuickBooks write: the readable text, then the tool line and the call's Arguments JSON. */
const command = (text, previewId) => `${text}\n\n── Technical details (exactly what will run) ──\nServer: estie    Tool: estmere_qbo_api_write\nArguments:\n${JSON.stringify({ preview_id: previewId, change_set: text }, null, 2)}`
/** Set n of a bundle fixture as the standalone preview the agent may have made earlier in the chat: its own text and model, exactly the page. */
const setAlone = (bundle, n) => {
  const s = bundle.sets[n - 1]
  return { change_set: bundle.change_set.split('\n').slice(s.first_line - 1, s.last_line).join('\n'), fingerprint: s.fingerprint, ledger_change_set: s.ledger_change_set, preview_id: id(7) }
}

describe('a single set is never drawn over a bundle\'s approval', () => {
  const bundle = fixture('rows-bundles/bundle-10')
  const set2 = setAlone(bundle, 2)

  it('the set\'s text really is inside the bundle\'s (the reason this matters)', () => {
    assert.ok(bundle.change_set.includes(set2.change_set))
    assert.equal(bundle.sets[1].count, 20)
  })

  it('bundle preview absent, set 2 ingested alone, approval names the bundle: no card, nothing answered, and recovery is asked to look', async () => {
    const conn = fakeConnection('a', { s: [{ command: command(bundle.change_set, bundle.preview_id), request_id: 'req-b' }] })
    const store = mk(conn)

    store.ingest(inSession(previewEvent(set2.preview_id, set2), 's'))
    await store.sweep('s')
    assert.deepEqual(store.cardsFor('s'), [], 'the native card stays')
    assert.equal(await store.decide(set2.preview_id, 'once', 'req-b'), false)
    assert.equal(conn.calls.filter(c => c.method === 'approval.respond').length, 0)
    assert.ok(conn.calls.some(c => c.method === 'session.events.since'), 'the chat\'s replay is read for the named preview')
    assert.deepEqual(store.mismatchesFor('s'), [], 'not shown as a text mismatch: the text is the bundle\'s, which the chat has not shown here yet')
  })

  it('the same approval for the set itself (naming the set\'s preview_id) still draws the set\'s card and answers it', async () => {
    const conn = fakeConnection('a', { s: [{ command: command(set2.change_set, set2.preview_id), request_id: 'req-1' }] })
    const store = mk(conn)

    store.ingest(inSession(previewEvent(set2.preview_id, set2), 's'))
    await store.sweep('s')
    assert.deepEqual(store.cardsFor('s').map(c => [c.previewId, c.requestId, c.status]), [[set2.preview_id, 'req-1', 'pending']])
    assert.equal(await store.decide(set2.preview_id, 'once', 'req-1'), true)
    assert.deepEqual(conn.calls.filter(c => c.method === 'approval.respond').map(c => c.params.request_id), ['req-1'])
  })

  it('the bundle approval with the bundle preview present draws the bundle, not the set', async () => {
    const conn = fakeConnection('a', { s: [{ command: command(bundle.change_set, bundle.preview_id), request_id: 'req-b' }] })
    const store = mk(conn)

    store.ingest(inSession(previewEvent(set2.preview_id, set2), 's'))
    store.ingest(inSession(previewEvent(bundle.preview_id, bundle), 's'))
    await store.sweep('s')
    assert.deepEqual(store.cardsFor('s').map(c => [c.previewId, c.requestId]), [[bundle.preview_id, 'req-b']])
  })

  it('re-checked before answering: a request whose call now names another preview is not answered from this card', async () => {
    const conn = fakeConnection('a', { s: [{ command: command(set2.change_set, set2.preview_id), request_id: 'req-1' }] })
    const store = mk(conn)

    store.ingest(inSession(previewEvent(set2.preview_id, set2), 's'))
    await store.sweep('s')
    assert.equal(store.cardsFor('s').length, 1)
    // between the draw and the click, the same request id now carries the bundle's call (the set text still inside it)
    conn.state.chats.s[0].command = command(bundle.change_set, bundle.preview_id)
    await store.decide(set2.preview_id, 'once', 'req-1')
    assert.equal(conn.calls.filter(c => c.method === 'approval.respond').length, 0, 'nothing answered')
    assert.equal(store.statusOf(set2.preview_id).kind, 'failed')
  })
})
