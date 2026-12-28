// 0.1.20 (Dec 22): the card stopped showing from the 4th background approval in a chat (recovery was capped per chat, not per approval), and a chat on
// another connection took 2-4 s to show its card (routes asked one by one, two full replays per recovery, a second approval.pending after recovery).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { createStore, GRACE_MS, RECOVER_TRIES } from '../../src/features/qbo-change-sets/store.js'
import { fakeConnection, filtered, fixture, nativeCommand, realEvent, wire } from './helpers.mjs'

const noTimer = { clearTimer: () => {}, setTimer: () => 1 }
const row = (name, requestId) => ({ command: filtered(nativeCommand(name)), request_id: requestId })
const frame = (name, seq) => ({ payload: realEvent(name).payload, seq, session_id: 's', type: 'tool.complete' })
const since = conn => conn.calls.filter(c => c.method === 'session.events.since').map(c => c.params)
const pending = conn => conn.calls.filter(c => c.method === 'approval.pending').length
const SIX = ['je-edit', 'je-create', 'je-delete', 'invoice-void', 'customer-rename', 'payment-create', 'memo-only']

describe('recovery is per approval request, not per chat', () => {
  it('7 consecutive background approvals in one chat (each preview missed live) all recover and draw the Estmere card', async () => {
    let t = 100000
    const dead = fakeConnection('personal', {}) // the active gateway does not hold the chat
    const events = { s: [] }
    const member = fakeConnection('member', { s: [] }, { epoch: 'ep-1', events })
    const store = createStore({ ...wire(dead, [member]), ...noTimer, now: () => t })

    for (const [i, name] of SIX.entries()) {
      events.s.push(frame(name, i * 3 + 1), { payload: { text: 'x' }, seq: i * 3 + 2, type: 'message.delta' })
      member.state.chats.s.splice(0, member.state.chats.s.length, row(name, `req-${i}`)) // the previous approval was answered; this one is new
      t += 5000 // the person takes a few seconds per approval
      await store.sweep('s')
      assert.deepEqual(store.cardsFor('s').map(c => [c.previewId, c.requestId, c.status]), [[fixture(name).preview_id, `req-${i}`, 'pending']], `approval #${i + 1}`)
    }

    // The first recovery learns the epoch (2 reads); every later one is ONE delta read from the last frame seen.
    const asked = since(member)

    assert.equal(asked.length, SIX.length + 1)
    assert.deepEqual(asked.slice(0, 3), [{ last_seen: 0, session_id: 's' }, { last_seen: 0, replay_epoch: 'ep-1', session_id: 's' }, { last_seen: 2, replay_epoch: 'ep-1', session_id: 's' }])
    assert.deepEqual(asked.at(-1), { last_seen: (SIX.length - 2) * 3 + 2, replay_epoch: 'ep-1', session_id: 's' })
    assert.equal(member.calls.filter(c => c.method === 'approval.respond').length, 0, 'recovery never answers anything')
  })

  it(`the same unmatched request stops asking after RECOVER_TRIES (${RECOVER_TRIES}); a new request in the same chat still recovers`, async () => {
    let t = 0
    const events = { s: [] } // its preview is in no replay
    const conn = fakeConnection('a', { s: [row('je-edit', 'req-broken')] }, { events })
    const store = createStore({ ...wire(conn), ...noTimer, now: () => t })

    for (let i = 0; i < 8; i++) {
      t += 5000
      await store.sweep('s')
    }

    assert.equal(since(conn).length, RECOVER_TRIES)
    assert.deepEqual(store.cardsFor('s'), [])

    events.s.push(frame('je-create', 1))
    conn.state.chats.s.push(row('je-create', 'req-new'))
    t += 5000
    await store.sweep('s')
    assert.equal(since(conn).length, RECOVER_TRIES + 1)
    assert.deepEqual(store.cardsFor('s').map(c => c.requestId), ['req-new'])
    t += 5000
    await store.sweep('s')
    assert.equal(since(conn).length, RECOVER_TRIES + 1, 'the broken one is still not retried')
  })

  it('retries of a request already tried wait RECOVER_GAP_MS', async () => {
    let t = 0
    const conn = fakeConnection('a', { s: [row('je-edit', 'req-1')] }, { events: { s: [] } })
    const store = createStore({ ...wire(conn), ...noTimer, now: () => t })

    await store.sweep('s')
    t += 1200
    await store.sweep('s')
    assert.equal(since(conn).length, 1)
    t += 4000
    await store.sweep('s')
    assert.equal(since(conn).length, 2)
  })
})

describe('replay cursor (replay_epoch + last_seen per chat and route)', () => {
  it('after a server restart (snapshot_required on the cached epoch) the replay starts again from 0 with the new epoch and still recovers', async () => {
    const events = { s: [frame('je-edit', 1)] }
    const conn = fakeConnection('a', { s: [row('je-edit', 'req-1')] }, { epoch: 'ep-1', events })
    const store = createStore({ ...wire(conn), ...noTimer })

    await store.sweep('s')
    assert.deepEqual(store.cardsFor('s').map(c => c.requestId), ['req-1'])

    // The runtime restarted: new epoch, frames numbered from 1 again.
    conn.state.epoch = 'ep-2'
    events.s.splice(0, events.s.length, frame('je-create', 1))
    conn.state.chats.s.splice(0, 1, row('je-create', 'req-2'))
    await store.sweep('s')

    assert.deepEqual(since(conn).slice(2), [{ last_seen: 1, replay_epoch: 'ep-1', session_id: 's' }, { last_seen: 0, replay_epoch: 'ep-2', session_id: 's' }])
    assert.deepEqual(store.cardsFor('s').map(c => c.requestId), ['req-2'])

    events.s.push(frame('je-delete', 2))
    conn.state.chats.s.splice(0, 1, row('je-delete', 'req-3'))
    await store.sweep('s')
    assert.deepEqual(since(conn).at(-1), { last_seen: 1, replay_epoch: 'ep-2', session_id: 's' }, 'back to one delta read on the new epoch')
    assert.deepEqual(store.cardsFor('s').map(c => c.requestId), ['req-3'])
  })

  it('the cursor belongs to the route: a chat found on another connection reads that replay from 0', async () => {
    const a = fakeConnection('a', {})
    const b = fakeConnection('b', { s: [row('je-edit', 'req-1')] }, { epoch: 'ep-b', events: { s: [frame('je-edit', 5)] } })
    const c = fakeConnection('c', {}, { epoch: 'ep-c', events: { s: [frame('je-create', 3)] } })
    const store = createStore({ ...wire(a, [b, c]), ...noTimer })

    await store.sweep('s')
    assert.equal(store.routeOf('s').connectionId, 'b')
    delete b.state.chats.s // the chat moved to c
    c.state.chats.s = [row('je-create', 'req-2')]
    await store.sweep('s') // b refuses: the route is dropped and looked for again
    await store.sweep('s')
    assert.equal(store.routeOf('s').connectionId, 'c')
    assert.deepEqual(since(c), [{ last_seen: 0, session_id: 's' }, { last_seen: 0, replay_epoch: 'ep-c', session_id: 's' }])
    assert.deepEqual(store.cardsFor('s').map(x => x.requestId), ['req-2'])
  })
})

describe('fewer round trips before the card', () => {
  it('after recovery the card is matched against the rows already read: ONE approval.pending per sweep', async () => {
    const conn = fakeConnection('a', { s: [row('je-edit', 'req-1')] }, { epoch: 'ep-1', events: { s: [frame('je-edit', 1)] } })
    const store = createStore({ ...wire(conn), ...noTimer })

    await store.sweep('s')
    assert.equal(pending(conn), 1)
    assert.deepEqual(store.cardsFor('s').map(c => c.requestId), ['req-1'])
  })

  it('routes are probed in parallel: a hanging connection does not hold up the one that holds the chat, and the active gateway is preferred', async () => {
    const asked = []
    const hold = () => {
      let reject
      const promise = new Promise((_, r) => (reject = r))

      return { promise, reject }
    }
    const activeCall = hold()
    const member = fakeConnection('member', { s: [row('je-edit', 'req-1')] })
    const routes = [{ connectionId: 'hung' }, { connectionId: 'member' }]
    const request = (route, method, params) => {
      asked.push(route.active ? 'active' : route.connectionId)
      if (route.active) return activeCall.promise
      if (route.connectionId === 'hung') return new Promise(() => {}) // never answers

      return member.request(method, params)
    }
    const store = createStore({ request, routes: async () => routes, ...noTimer })

    store.ingest({ ...realEvent('je-edit'), session_id: 's' })

    const run = store.sweep('s')

    await new Promise(resolve => setTimeout(resolve, 5))
    assert.deepEqual(asked.sort(), ['active', 'hung', 'member'], 'all asked at once, before the active gateway has even answered')
    activeCall.reject(new Error('not in memory'))
    await run // finishes although "hung" never answers
    assert.equal(store.routeOf('s').connectionId, 'member')
    assert.deepEqual(store.cardsFor('s').map(c => c.requestId), ['req-1'])

    // Both answer: the active gateway wins even when the other route answered first.
    const slowActive = fakeConnection('active', { t: [] })
    const quick = fakeConnection('quick', { t: [] })
    const store2 = createStore({
      request: (route, m, p) => (route.active ? new Promise(resolve => setTimeout(resolve, 10)).then(() => slowActive.request(m, p)) : quick.request(m, p)),
      routes: async () => [{ connectionId: 'quick' }],
      ...noTimer
    })

    await store2.sweep('t')
    assert.equal(store2.routeOf('t').active, true)
  })

  it('review P1: rows that changed while the replay was read are corrected by the next poll (the chat stays watched after a recovery)', async () => {
    let t = 100000
    const timers = []
    const conn = fakeConnection('a', { s: [row('je-edit', 'req-old')] }, { events: { s: [frame('je-edit', 1)] } })
    const request = async (route, m, p) => {
      const out = await conn.request(m, p)

      if (m === 'session.events.since') conn.state.chats.s.splice(0, 1, row('je-edit', 'req-current')) // answered on the native card, asked again, mid-replay

      return out
    }
    const store = createStore({ clearTimer: () => {}, now: () => t, request, routes: async () => [], setTimer: fn => (timers.push(fn), timers.length) })
    const release = store.retain('s') // composer mounted, nothing watched yet

    await new Promise(resolve => setTimeout(resolve, 5))
    assert.deepEqual(store.cardsFor('s').map(c => c.requestId), ['req-old'], 'drawn from the rows read before the replay')
    assert.equal(timers.length, 1, 'a recovery keeps the chat on the poll')
    t += 1200
    timers[0]()
    await new Promise(resolve => setTimeout(resolve, 5))
    assert.deepEqual(store.cardsFor('s').map(c => c.requestId), ['req-current'])
    release()
  })

  it('review P1: the ACTIVE probe is pinned to the connection active when it was sent, even if the app switches while routes are listed', async () => {
    let active = { active: true, connectionId: 'conn-a' }
    const a = fakeConnection('a', { s: [row('je-edit', 'req-1')] })
    let listed
    const store = createStore({
      activeRoute: () => active,
      request: (route, m, p) => a.request(m, p),
      routes: () => new Promise(resolve => (listed = resolve)),
      ...noTimer
    })

    store.ingest({ ...realEvent('je-edit'), session_id: 's' })

    const run = store.sweep('s')

    await new Promise(resolve => setTimeout(resolve, 5))
    active = { active: true, connectionId: 'conn-b' } // switched before the route list came back
    listed([])
    await run
    assert.equal(store.routeOf('s').connectionId, 'conn-a')
    await store.decide(fixture('je-edit').preview_id, 'once', 'req-1')
    assert.equal(a.calls.filter(c => c.method === 'approval.respond').length, 0, 'not answered through a connection that is no longer active')
    assert.match(store.statusOf(fixture('je-edit').preview_id).error, /active connection changed/)
  })

  it('an approval.request event for a QuickBooks write looks at that chat at once; any other approval watches nothing', async () => {
    const conn = fakeConnection('a', { s: [row('je-edit', 'req-1')] }, { events: { s: [frame('je-edit', 1)] } })
    const timers = []
    const store = createStore({ ...wire(conn), clearTimer: () => {}, setTimer: fn => (timers.push(fn), timers.length) })
    const release = store.retain('s')

    await new Promise(resolve => setTimeout(resolve, 5))
    assert.equal(store.asked({ payload: { command: 'rm -rf /tmp/x', prompt_id: 'p1' }, session_id: 's', type: 'approval.request' }), false)
    assert.equal(store.asked({ payload: { command: row('je-edit', 'x').command }, type: 'approval.request' }), false, 'no chat named')
    assert.equal(store.asked({ payload: { command: row('je-edit', 'x').command, prompt_id: 'req-1' }, session_id: 's', type: 'approval.request' }), true)
    assert.equal(timers.length, 1)
    await new Promise(resolve => setTimeout(resolve, 5))
    assert.deepEqual(store.cardsFor('s').map(c => c.requestId), ['req-1'])
    release()
  })

  // Changed for the fail safe (Dec 28): the native card used to come back after GRACE_MS ("not drawn in time: the native card is back") and "Show the plain
  // card" (store.showNative) ended the hide at once. Now it stays hidden past the grace, the placeholder becomes the Reject-only panel, and showNative is gone.
  it('the native card of a QuickBooks write is hidden from its approval.request, with a placeholder for GRACE_MS, and does NOT come back if nothing draws', () => {
    const conn = fakeConnection('a', { s: [] }) // not pending yet and no preview known: nothing can draw it
    let clock = 1_000_000
    const laters = []
    const store = createStore({ ...wire(conn), clearTimer: () => {}, now: () => clock, setTimer: () => 1, later: (fn, ms) => laters.push([fn, ms]) })
    let bumps = 0

    store.subscribe(() => { bumps += 1 })
    store.asked({ payload: { command: 'rm -rf /tmp/x', prompt_id: 'p1' }, session_id: 's', type: 'approval.request' })
    assert.deepEqual(store.claimed(), [], 'any other approval: nothing hidden')
    store.asked({ payload: { command: row('je-edit', 'x').command, prompt_id: 'req-9' }, session_id: 's', type: 'approval.request' })
    assert.deepEqual(store.claimed(), [{ requestId: 'req-9', sessionId: 's' }], 'hidden at once, before any round trip')
    assert.deepEqual(store.preparing('s'), ['req-9'])
    assert.deepEqual(store.preparing('other'), [])
    assert.ok(bumps >= 1 && laters.some(([, ms]) => ms > GRACE_MS), 'a look is scheduled for when the grace ends')
    clock += GRACE_MS + 1
    laters.forEach(([fn]) => fn())
    assert.deepEqual(store.claimed(), [{ requestId: 'req-9', sessionId: 's' }], 'not drawn in time: the native card stays hidden (fail safe)')
    assert.deepEqual(store.preparing('s'), [])
    assert.deepEqual(store.failSafeFor('s').map(e => [e.requestId, e.phase]), [['req-9', 'blocked']], 'the Reject-only panel instead')
    assert.equal(GRACE_MS, 15000)
    assert.equal(store.showNative, undefined, 'no way to bring the plain card back')
    store.dispose()
  })

  // Changed for the fail safe (Dec 28): releasing the claim past the grace used to bring the native card back at once; now the asked request stays hidden
  // until a pass that started after it no longer lists it (it was answered or withdrawn elsewhere).
  it('a drawn card keeps the native card hidden after the grace; a request no pass lists any more is no longer hidden', async () => {
    const conn = fakeConnection('a', { s: [] })
    let clock = 1_000_000
    const store = createStore({ ...wire(conn), clearTimer: () => {}, now: () => clock, setTimer: () => 1, later: () => {} })

    store.asked({ payload: { command: row('je-edit', 'x').command, prompt_id: 'req-7' }, session_id: 's', type: 'approval.request' })
    const releaseClaim = store.claim('s', 'req-7') // the card was drawn and mounted
    assert.deepEqual(store.preparing('s'), [], 'drawn: no placeholder')
    clock += GRACE_MS + 1
    assert.deepEqual(store.claimed(), [{ requestId: 'req-7', sessionId: 's' }], 'still hidden by the real claim')
    releaseClaim()
    assert.deepEqual(store.claimed(), [{ requestId: 'req-7', sessionId: 's' }], 'no pass has answered since the ask: still hidden')
    await store.sweep('s') // the chat lists no such approval any more
    assert.deepEqual(store.claimed(), [])
    store.dispose()
  })
})
