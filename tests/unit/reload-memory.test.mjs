// A plugin hot reload (the signed updater installing a new plugin.js while a QuickBooks card is open) must not lose the person's place, must not
// let the native card become approvable, and must not answer anything. card-pages.js keeps the place and the hand-over on the window (memory only).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { createCardPages, GUARD_KEY, GUARD_MAX_AGE_MS, leaveReloadGuard, PAGES_KEPT, PAGES_KEY, PAGES_TTL_MS, takeReloadGuard } from '../../src/features/qbo-change-sets/card-pages.js'
import { createStore, GRACE_MS } from '../../src/features/qbo-change-sets/store.js'
import { fakeConnection, filtered, nativeCommand, realEvent } from './helpers.mjs'

const P1 = 'a'.repeat(32)
const P2 = 'b'.repeat(32)

describe('card pages: where the person was on a card, across a plugin reload', () => {
  it('is keyed by chat + request + preview: another request, preview or chat gets nothing', () => {
    const holder = {}
    const pages = createCardPages({ holder })

    pages.set('s1', 'req-1', P1, { item: 2 })
    pages.set('s1', 'req-1', P1, { page: 3 })
    assert.deepEqual(pages.get('s1', 'req-1', P1), { item: 2, page: 3 })
    assert.equal(pages.get('s1', 'req-2', P1), null) // the agent asked again: a new request starts on page 1
    assert.equal(pages.get('s1', 'req-1', P2), null) // a new preview
    assert.equal(pages.get('s2', 'req-1', P1), null) // another chat
  })

  it('a NEW incarnation (a new createCardPages on the same window) reads what the old one wrote; a fresh window has nothing', () => {
    const win = {}

    createCardPages({ holder: win }).set('s1', 'req-1', P1, { item: 2, page: 1 })
    assert.deepEqual(createCardPages({ holder: win }).get('s1', 'req-1', P1), { item: 2, page: 1 })
    assert.equal(createCardPages({ holder: {} }).get('s1', 'req-1', P1), null)
    assert.equal(Object.keys(win).join(), PAGES_KEY) // one plain record on the window, nothing else
  })

  it('is capped (oldest dropped) and aged out', () => {
    let t = 1_000_000
    const holder = {}
    const pages = createCardPages({ holder, now: () => t })

    for (let i = 0; i < PAGES_KEPT + 5; i += 1) pages.set('s1', `req-${i}`, P1, { item: 1 })
    assert.equal(pages.size(), PAGES_KEPT)
    assert.equal(pages.get('s1', 'req-0', P1), null)
    assert.deepEqual(pages.get('s1', `req-${PAGES_KEPT + 4}`, P1), { item: 1, page: 0 })
    t += PAGES_TTL_MS
    assert.equal(pages.size(), 0)
  })

  it('ignores junk another version (or anything else) left on the window, and bad ids or indexes', () => {
    const holder = { [PAGES_KEY]: { entries: 'nope', v: 2 } }
    const pages = createCardPages({ holder })

    assert.equal(pages.get('s1', 'req-1', P1), null)
    pages.set('s1', 'req-1', P1, { item: -1, page: 1.5 })
    assert.deepEqual(pages.get('s1', 'req-1', P1), { item: 0, page: 0 })
    pages.set('bad id', 'req-1', P1, { item: 1 })
    assert.equal(pages.size(), 1)
  })

  it('forget drops every place of an answered request', () => {
    const pages = createCardPages({ holder: {} })

    pages.set('s1', 'req-1', P1, { item: 1 })
    pages.set('s1', 'req-1', P2, { item: 1 })
    pages.set('s1', 'req-10', P1, { item: 1 })
    pages.forget('s1', 'req-1')
    assert.equal(pages.get('s1', 'req-1', P1), null)
    assert.equal(pages.get('s1', 'req-1', P2), null)
    assert.deepEqual(pages.get('s1', 'req-10', P1), { item: 1, page: 0 })
  })
})

describe('reload guard: the hidden native cards are handed to the next incarnation', () => {
  it('is taken once, and only when fresh', () => {
    let t = 5_000_000
    const holder = {}

    leaveReloadGuard([{ requestId: 'req-1', sessionId: 's1' }, { requestId: 'bad id', sessionId: 's1' }], { holder, now: () => t })
    assert.deepEqual(takeReloadGuard({ holder, now: () => t }), [{ requestId: 'req-1', sessionId: 's1' }])
    assert.deepEqual(takeReloadGuard({ holder, now: () => t }), [])
    leaveReloadGuard([{ requestId: 'req-1', sessionId: 's1' }], { holder, now: () => t })
    t += GUARD_MAX_AGE_MS + 1
    assert.deepEqual(takeReloadGuard({ holder, now: () => t }), [])
    assert.equal(GUARD_KEY in holder, false)
  })

  const timers = () => {
    const later = []

    return { later: (fn, ms) => later.push({ fn, ms }), list: later, clearTimer: () => {}, setTimer: () => 1 }
  }

  it('dispose leaves the guarded QuickBooks writes; the next store hides them at once, redraws the card from the replay, and answers nothing', async () => {
    const holder = {}
    let t = 10_000_000
    const now = () => t
    const ev = realEvent('je-edit')
    const conn = fakeConnection('a', { s1: [{ command: filtered(nativeCommand('je-edit')), request_id: 'req-1' }] }, { events: { s1: [{ payload: ev.payload, seq: 1, type: 'tool.complete' }] } })
    const mk = () => createStore({ holder, now, request: (_r, m, p) => conn.request(m, p), ...timers() })

    const old = mk()
    const release = old.retain('s1')

    old.ingest(ev)
    await old.sweep('s1')
    assert.equal(old.cardsFor('s1').length, 1)
    release()
    old.dispose()
    assert.ok(holder[GUARD_KEY])

    const next = mk()

    // before any RPC answers: the native card of req-1 in s1 is already one the hider hides (and makes inert)
    assert.deepEqual(next.adoptReloadGuard(), [{ requestId: 'req-1', sessionId: 's1' }])
    assert.deepEqual(next.claimed(), [{ requestId: 'req-1', sessionId: 's1' }])
    assert.deepEqual(next.preparing('s1'), ['req-1'])
    await next.sweep('s1') // the adopt's own look (approval.pending, then the chat's replay)
    assert.deepEqual(next.cardsFor('s1').map(c => [c.requestId, c.status]), [['req-1', 'pending']])
    assert.equal(conn.calls.filter(c => c.method === 'approval.respond').length, 0)
    t += GRACE_MS + 1
    assert.deepEqual(next.claimed(), [{ requestId: 'req-1', sessionId: 's1' }]) // still pending: still hidden (now by the store's own pass)
  })

  it('a request answered elsewhere during the reload is let go once the grace is over and a pass no longer lists it', async () => {
    const holder = {}
    let t = 20_000_000
    const conn = fakeConnection('a', { s1: [] })
    const next = createStore({ holder, now: () => t, request: (_r, m, p) => conn.request(m, p), ...timers() })

    leaveReloadGuard([{ requestId: 'req-9', sessionId: 's1' }], { holder, now: () => t })
    next.adoptReloadGuard()
    await next.sweep('s1')
    assert.deepEqual(next.claimed(), [{ requestId: 'req-9', sessionId: 's1' }]) // inside the grace
    t += GRACE_MS + 1
    await next.sweep('s1')
    assert.deepEqual(next.claimed(), [])
  })

  // review of 9c7bb41 (P2): an Approve clicked just before the reload is waiting on its fresh approval.pending look when the old store is disposed;
  // the new copy owns the card from then on, so the old one must not answer when the look comes back.
  it('a click waiting on its fresh look when the store is disposed sends nothing', async () => {
    const holder = {}
    const ev = realEvent('je-edit')
    const conn = fakeConnection('a', { s1: [{ command: filtered(nativeCommand('je-edit')), request_id: 'req-1' }] }, { events: { s1: [{ payload: ev.payload, seq: 1, type: 'tool.complete' }] } })
    let hold = null
    const request = (_r, m, p) => (m === 'approval.pending' && hold ? hold.then(() => conn.request(m, p)) : conn.request(m, p))
    const old = createStore({ holder, now: () => 30_000_000, request, ...timers() })
    const release = old.retain('s1')

    old.ingest(ev)
    await old.sweep('s1')
    const [card] = old.cardsFor('s1')
    let open
    hold = new Promise(resolve => { open = resolve })
    const clicked = old.decide(card.previewId, 'once', card.requestId)

    release()
    old.dispose()
    open()
    await clicked
    assert.equal(conn.calls.filter(c => c.method === 'approval.respond').length, 0)
  })

  it('a store disposed with nothing hidden hands over nothing', () => {
    const holder = {}
    const s = createStore({ holder, request: async () => ({ approvals: [] }), ...timers() })

    s.dispose()
    assert.deepEqual(takeReloadGuard({ holder }), [])
  })
})
