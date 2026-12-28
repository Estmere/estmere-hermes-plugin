// Gateway option 1 (RJ, Dec 26): a long set is approved with preview_id + fingerprint instead of the whole text (the model no longer retypes 35,000
// characters before the card can appear). The plugin draws it only when the approval's WHOLE Arguments block is exactly this preview's id and fingerprint.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { fingerprintOf, isApprovalByFingerprint, previewFromEvent } from '../../src/features/qbo-change-sets/model.js'
import { createStore } from '../../src/features/qbo-change-sets/store.js'
import { fakeConnection, filtered, fixture, nativeCommand, realEvent, wire } from './helpers.mjs'

const NAME = 'je-edit'
const preview = previewFromEvent(realEvent(NAME))
const pid = fixture(NAME).preview_id
const fp = fingerprintOf(preview.wire.text)

/** The plain card Hermes shows for a write called with these arguments: the real je-edit card, its verbatim block dropped and its Arguments replaced. */
function command(args) {
  const real = nativeCommand(NAME)
  const head = real.slice(0, real.indexOf('QUICKBOOKS CHANGE SET'))
  const tech = real.slice(real.indexOf('── Technical details'), real.indexOf('Arguments:\n{\n') + 'Arguments:\n{\n'.length)
  const lines = Object.entries(args).map(([k, v], i, all) => `  "${k}": ${JSON.stringify(v)}${i < all.length - 1 ? ',' : ''}`)
  return `${head}\n  Also sent: preview_id, fingerprint\n\n${tech}${lines.join('\n')}\n}`
}

describe('approval by fingerprint (gateway option 1)', () => {
  it('exactly this preview\'s id and fingerprint, and nothing else, is this preview\'s approval', () => {
    assert.match(fp, /^[0-9a-f]{12}$/)
    assert.equal(isApprovalByFingerprint(command({ preview_id: pid, fingerprint: fp }), pid, preview.wire), true)
    assert.equal(isApprovalByFingerprint(command({ fingerprint: fp, preview_id: pid }), pid, preview.wire), true, 'either order')
    assert.equal(isApprovalByFingerprint(command({ preview_id: pid, fingerprint: '0'.repeat(12) }), pid, preview.wire), false, 'another fingerprint')
    assert.equal(isApprovalByFingerprint(command({ preview_id: 'f'.repeat(32), fingerprint: fp }), pid, preview.wire), false, 'another preview')
    assert.equal(isApprovalByFingerprint(command({ preview_id: pid, fingerprint: fp, item_ids: [1] }), pid, preview.wire), false, 'anything more in the call')
    assert.equal(isApprovalByFingerprint(command({ preview_id: pid }), pid, preview.wire), false, 'no fingerprint')
    const cut = command({ preview_id: pid, fingerprint: fp }).replace(/\n\}$/, '')
    assert.equal(isApprovalByFingerprint(cut, pid, preview.wire), false, 'a cut Arguments block names nothing')
    assert.equal(isApprovalByFingerprint(command({ preview_id: pid, fingerprint: fp }).replace('estmere_qbo_api_write', 'estmere_other_tool'), pid, preview.wire), false, 'another tool')
  })

  it('the store draws the card for such an approval, and answers it after a fresh look', async () => {
    const row = { command: filtered(command({ preview_id: pid, fingerprint: fp })), request_id: 'req-fp' }
    const conn = fakeConnection('a', { s: [row] }, { events: { s: [{ payload: realEvent(NAME).payload, seq: 1, session_id: 's', type: 'tool.complete' }] } })
    const store = createStore({ ...wire(conn), clearTimer: () => {}, setTimer: () => 1 })
    const release = store.retain('s')

    store.ingest({ payload: realEvent(NAME).payload, session_id: 's', type: 'tool.complete' })
    await store.sweep('s')
    assert.deepEqual(store.cardsFor('s').map(c => [c.previewId, c.requestId]), [[pid, 'req-fp']])
    assert.equal(await store.decide(pid, 'once', 'req-fp'), true)
    assert.deepEqual(conn.calls.filter(c => c.method === 'approval.respond').map(c => c.params.request_id), ['req-fp'])
    release()
    store.dispose()
  })

  // Changed for the fail safe (Dec 28): this used to say "the plain card stays the approval". The plain card shows only preview_id and fingerprint, so it is
  // hidden and the Reject-only panel stands in.
  it('a wrong fingerprint draws nothing; the native card stays hidden and only Reject is offered', async () => {
    const row = { command: filtered(command({ preview_id: pid, fingerprint: '1'.repeat(12) })), request_id: 'req-bad' }
    const conn = fakeConnection('a', { s: [row] })
    const store = createStore({ ...wire(conn), clearTimer: () => {}, setTimer: () => 1 })
    const release = store.retain('s')

    store.ingest({ payload: realEvent(NAME).payload, session_id: 's', type: 'tool.complete' })
    await store.sweep('s')
    assert.deepEqual(store.cardsFor('s'), [])
    assert.deepEqual(store.claimed(), [{ requestId: 'req-bad', sessionId: 's' }])
    assert.deepEqual(store.failSafeFor('s').map(e => [e.requestId, e.phase]), [['req-bad', 'blocked']])
    assert.equal(conn.calls.filter(c => c.method === 'approval.respond').length, 0)
    release()
    store.dispose()
  })
})
