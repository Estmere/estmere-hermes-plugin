import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { ACTIVE, createStore, MAX_KEPT, SETTLE_MS } from '../../src/features/qbo-change-sets/store.js'
import { fakeConnection, fixture, filtered, id, nativeCommand, previewEvent, realEvent, TOOL, wire } from './helpers.mjs'

const noTimer = { clearTimer: () => {}, setTimer: () => 1 }
const row = (name, requestId) => ({ command: filtered(nativeCommand(name)), request_id: requestId })
const inSession = (event, sid) => ({ ...event, session_id: sid })
let REQ = 'req-1'
const mk = (w, extra = {}) => createStore({ request: w.request, routes: w.routes, ...noTimer, ...extra })
const single = conn => wire(conn)

describe('estmere store: ingest', () => {
  it('keeps the gateway\'s preview from the exact tool and ignores everything else', () => {
    const store = mk(single(fakeConnection('a')))

    assert.equal(store.ingest(previewEvent(id(1), fixture('je-edit'))), true)
    assert.ok(store.wire(id(1)))
    assert.equal(store.ingest(previewEvent(id(2), fixture('je-edit'), 'mcp__other__estmere_qbo_api_preview')), false)
    assert.equal(store.ingest(previewEvent(id(3), fixture('je-edit'), 'mcp__estie__estmere_qbo_api_read')), false)
    assert.equal(store.ingest({ payload: { name: TOOL, result: { preview_id: 'x', change_set: 'y', ledger_change_set: {} } }, type: 'tool.complete' }), false)
    assert.equal(store.ingest(previewEvent(id(4), { ...fixture('je-edit'), ledger_change_set: { ...fixture('je-edit').ledger_change_set, schema: 'qbo-change-set/1' } })), false, 'an older schema is not drawn')
    assert.equal(store.wire(id(2)), undefined)
  })

  it('keeps at most MAX_KEPT previews, and the REAL tool.complete event is accepted', () => {
    const store = mk(single(fakeConnection('a')))

    for (let i = 0; i < MAX_KEPT + 5; i++) store.ingest(previewEvent(`p${String(i).padStart(3, '0')}xxxxxxxx`, fixture('je-edit')))
    assert.equal(store.wire('p000xxxxxxxx'), undefined)
    assert.ok(store.wire(`p${String(MAX_KEPT + 4).padStart(3, '0')}xxxxxxxx`))
    assert.equal(mk(single(fakeConnection('a'))).ingest(realEvent('je-edit')), true)
  })
})

describe('estmere store: one card per pending approval, in the chat it belongs to', () => {
  it('finds the pending QuickBooks approval of THE chat and draws it only for that chat', async () => {
    const conn = fakeConnection('a', { 's-1': [row('je-edit', 'req-1')], 's-2': [] })
    const store = mk(single(conn))

    store.ingest(inSession(realEvent('je-edit'), 's-1'))
    await store.sweep('s-1')
    await store.sweep('s-2')

    assert.deepEqual(store.cardsFor('s-1').map(c => [c.previewId, c.requestId, c.status]), [[fixture('je-edit').preview_id, 'req-1', 'pending']])
    assert.deepEqual(store.cardsFor('s-2'), [], 'another chat gets no card')
    assert.deepEqual(store.cardsFor(null), [])
  })

  it('a preview made in chat A is never tied to an approval pending in chat B, even with the same text', async () => {
    const conn = fakeConnection('a', { 's-a': [], 's-b': [row('je-edit', 'req-b')] })
    const store = mk(single(conn))

    store.ingest(inSession(realEvent('je-edit'), 's-a'))
    await store.sweep('s-b')
    assert.deepEqual(store.cardsFor('s-b'), [])
  })

  it('draws nothing for an approval that is not the QuickBooks write for exactly that text', async () => {
    const other = { command: filtered(nativeCommand('je-edit')).replace('Tool: estmere_qbo_api_write', 'Tool: estmere_google_api_write'), request_id: 'req-9' }
    const altered = { command: filtered(nativeCommand('je-edit')).replace('100.00', '900.00'), request_id: 'req-8' }
    const conn = fakeConnection('a', { s: [other, altered] })
    const store = mk(single(conn))

    store.ingest(inSession(realEvent('je-edit'), 's'))
    await store.sweep('s')
    assert.deepEqual(store.cardsFor('s'), [])
    assert.equal(conn.calls.filter(c => c.method === 'approval.respond').length, 0)
  })

  it('two previews with the same text are ambiguous: neither is taken, the native card stays', async () => {
    const conn = fakeConnection('a', { s: [row('je-edit', 'req-1')] })
    const store = mk(single(conn))

    store.ingest(inSession(previewEvent(id(1), fixture('je-edit')), 's'))
    store.ingest(inSession(previewEvent(id(2), fixture('je-edit')), 's'))
    await store.sweep('s')
    assert.deepEqual(store.cardsFor('s'), [])
  })

  it('two same-text previews (0.1.17, Dec 21): the approval naming the second preview_id in its Arguments draws the card for the second only', async () => {
    const named = fixture('je-edit').preview_id
    const conn = fakeConnection('a', { s: [row('je-edit', 'req-1')] })
    const store = mk(single(conn))

    store.ingest(inSession(previewEvent(id(1), fixture('je-edit')), 's'))
    store.ingest(inSession(previewEvent(named, fixture('je-edit')), 's'))
    await store.sweep('s')
    assert.deepEqual(store.cardsFor('s').map(c => [c.previewId, c.requestId, c.status]), [[named, 'req-1', 'pending']])
    assert.equal(store.statusOf(id(1)).kind, 'none')
    assert.deepEqual(store.mismatchesFor('s'), [], 'the text matches: no mismatch note')
    assert.equal(conn.calls.filter(c => c.method === 'approval.respond').length, 0)
  })

  it('two same-text previews: an approval naming neither id, or no preview_id at all, stays native', async () => {
    const named = fixture('je-edit').preview_id
    const command = filtered(nativeCommand('je-edit'))
    const noId = command.replace(`  "preview_id": "${named}",\n`, '')
    const humanOnly = noId.replace('Nothing is sent to QuickBooks until you approve.', `Nothing is sent to QuickBooks until you approve.\n  "preview_id": "${id(2)}",`)

    assert.notEqual(noId, command, 'the fixture really loses its preview_id')
    for (const cmd of [command, noId, humanOnly]) {
      const conn = fakeConnection('a', { s: [{ command: cmd, request_id: 'req-1' }] })
      const store = mk(single(conn))

      store.ingest(inSession(previewEvent(id(1), fixture('je-edit')), 's'))
      store.ingest(inSession(previewEvent(id(2), fixture('je-edit')), 's'))
      await store.sweep('s')
      assert.deepEqual(store.cardsFor('s'), [])
      assert.deepEqual(store.mismatchesFor('s'), [])
    }
  })

  it('an approval answered somewhere else (the native card, a timeout) leaves the card as answered, and a late click answers nothing', async () => {
    const conn = fakeConnection('a', { s: [row('je-edit', 'req-1')] })
    const store = mk(single(conn))
    const pid = fixture('je-edit').preview_id

    store.ingest(inSession(realEvent('je-edit'), 's'))
    await store.sweep('s')
    conn.state.chats.s.length = 0
    await store.sweep('s')
    assert.equal(store.statusOf(pid).kind, 'answered')
    assert.equal(await store.decide(pid, 'once', REQ), false)
    assert.equal(conn.calls.filter(c => c.method === 'approval.respond').length, 0)
  })
})

describe('estmere store: answering', () => {
  it('Approve answers the pending approval once with exactly the native fallback\'s params, in THAT chat', async () => {
    const conn = fakeConnection('a', { 's-1': [row('je-edit', 'req-1')] })
    const store = mk(single(conn))
    const pid = fixture('je-edit').preview_id

    store.ingest(inSession(realEvent('je-edit'), 's-1'))
    await store.sweep('s-1')
    assert.equal(await store.decide(pid, 'once', REQ), true)
    assert.deepEqual(conn.calls.filter(c => c.method === 'approval.respond').map(c => c.params), [{ all: false, choice: 'once', request_id: 'req-1', session_id: 's-1' }])
    assert.equal(store.statusOf(pid).kind, 'approved')
    assert.equal(await store.decide(pid, 'deny', REQ), false, 'once answered, it is never answered again')
  })

  it('Reject answers deny; nothing is ever sent as all:true, session or always', async () => {
    const conn = fakeConnection('a', { s: [row('je-edit', 'req-1')] })
    const store = mk(single(conn))
    const pid = fixture('je-edit').preview_id

    store.ingest(inSession(realEvent('je-edit'), 's'))
    await store.sweep('s')
    assert.equal(await store.decide(pid, 'session', REQ), false)
    assert.equal(await store.decide(pid, 'always', REQ), false)
    await store.decide(pid, 'deny', REQ)
    assert.deepEqual(conn.calls.filter(c => c.method === 'approval.respond').map(c => [c.params.choice, c.params.all]), [['deny', false]])
    assert.equal(store.statusOf(pid).kind, 'rejected')
  })

  it('decide() before the approval is pending answers nothing and queues nothing', async () => {
    const conn = fakeConnection('a', { s: [] })
    const store = mk(single(conn))

    store.ingest(inSession(realEvent('je-edit'), 's'))
    assert.equal(await store.decide(fixture('je-edit').preview_id, 'once', 'req-1'), false)
    conn.state.chats.s.push(row('je-edit', 'req-1'))
    await store.sweep('s')
    assert.equal(conn.calls.filter(c => c.method === 'approval.respond').length, 0, 'the earlier click is not remembered')
  })

  it('an approval that is no longer waiting is reported, and a socket error is shown and can be tried again', async () => {
    const conn = fakeConnection('a', { s: [row('je-edit', 'req-1')] })
    const store = mk(single(conn))
    const pid = fixture('je-edit').preview_id

    store.ingest(inSession(realEvent('je-edit'), 's'))
    await store.sweep('s')
    conn.state.chats.s.length = 0
    await store.decide(pid, 'once', REQ)
    assert.equal(store.statusOf(pid).kind, 'failed')
    assert.match(store.statusOf(pid).error, /no longer waiting/)

    const conn2 = fakeConnection('a', { s: [row('je-edit', 'req-2')] })
    let boom = true
    const w = { request: (route, method, params) => (method === 'approval.respond' && boom ? Promise.reject(new Error('socket closed')) : conn2.request(method, params)), routes: async () => [] }
    const store2 = mk(w)

    store2.ingest(inSession(realEvent('je-edit'), 's'))
    await store2.sweep('s')
    await store2.decide(pid, 'once', 'req-2')
    assert.deepEqual([store2.statusOf(pid).kind, store2.statusOf(pid).error], ['failed', 'socket closed'])
    boom = false
    await store2.decide(pid, 'once', 'req-2')
    assert.equal(store2.statusOf(pid).kind, 'approved')
  })

  it('a settled card goes away after SETTLE_MS', async () => {
    let t = 1000
    const conn = fakeConnection('a', { s: [row('je-edit', 'req-1')] })
    const store = mk(single(conn), { now: () => t })

    store.ingest(inSession(realEvent('je-edit'), 's'))
    await store.sweep('s')
    await store.decide(fixture('je-edit').preview_id, 'once', 'req-1')
    assert.equal(store.cardsFor('s').length, 1)
    t += SETTLE_MS + 1
    assert.equal(store.cardsFor('s').length, 0)
  })

  it('a disposed store (plugin unloaded or hot-reloaded) never asks or answers again', async () => {
    const conn = fakeConnection('a', { s: [row('je-edit', 'req-1')] })
    const store = mk(single(conn))

    store.ingest(inSession(realEvent('je-edit'), 's'))
    await store.sweep('s')
    store.dispose()
    await store.sweep('s')
    assert.equal(conn.calls.filter(c => c.method === 'approval.pending').length, 1)
  })
})

describe('estmere store: two connections open (the re-test failure)', () => {
  it('asks the ACTIVE gateway first, and when it does not hold the chat, finds the connection that does and answers there and only there', async () => {
    const active = fakeConnection('personal', { 'p-chat': [] }) // the other Hermes, in the same Desktop app
    const member = fakeConnection('member', { 'm-chat': [row('je-edit', 'req-1')] }) // the member runtime
    const store = mk(wire(active, [member]))
    const pid = fixture('je-edit').preview_id

    store.ingest(inSession(realEvent('je-edit'), 'm-chat'))
    await store.sweep('m-chat')

    assert.equal(store.cardsFor('m-chat').length, 1)
    await store.decide(pid, 'once', REQ)
    assert.deepEqual(member.calls.filter(c => c.method === 'approval.respond').map(c => c.params), [{ all: false, choice: 'once', request_id: 'req-1', session_id: 'm-chat' }])
    assert.equal(active.calls.filter(c => c.method === 'approval.respond').length, 0, 'the other connection is never asked to answer')
    assert.equal(store.statusOf(pid).kind, 'approved')
  })

  it('the chat that is focused elsewhere is never queried: only this chat\'s id is sent, whatever else is open', async () => {
    const active = fakeConnection('personal', { 'p-chat': [] })
    const member = fakeConnection('member', { 'm-chat': [row('je-edit', 'req-1')] })
    const store = mk(wire(active, [member]))

    store.ingest(inSession(realEvent('je-edit'), 'm-chat'))
    await store.sweep('m-chat')

    const asked = [...active.calls, ...member.calls].map(c => c.params.session_id)

    assert.ok(asked.every(sid => sid === 'm-chat'))
    assert.ok(!asked.includes('p-chat'))
  })

  it('when the active gateway holds the chat, it wins: other routes are only probed with the read-only approval.pending (in parallel) and never used', async () => {
    const active = fakeConnection('member', { 'm-chat': [row('je-edit', 'req-1')] })
    const other = fakeConnection('other', {})
    const w = wire(active, [other])
    const store = mk(w)

    store.ingest(inSession(realEvent('je-edit'), 'm-chat'))
    await store.sweep('m-chat')
    assert.deepEqual(other.calls.map(c => c.method), ['approval.pending'])
    assert.equal(store.routeOf('m-chat').active, true)
    await store.sweep('m-chat')
    await store.decide(fixture('je-edit').preview_id, 'once', 'req-1')
    assert.deepEqual(other.calls.map(c => c.method), ['approval.pending'], 'once found, only the active gateway is asked or answered')
  })

  it('a chat no connection holds gets no card and no buttons, and is not hammered (backoff)', async () => {
    let t = 0
    const a = fakeConnection('a', {})
    const b = fakeConnection('b', {})
    const store = mk(wire(a, [b]), { now: () => t })

    store.ingest(inSession(realEvent('je-edit'), 'ghost'))
    await store.sweep('ghost')
    const first = a.calls.length + b.calls.length

    await store.sweep('ghost')
    await store.sweep('ghost')
    assert.equal(a.calls.length + b.calls.length, first, 'inside the backoff nothing more is asked')
    assert.deepEqual(store.cardsFor('ghost'), [])
    assert.equal(store.routeOf('ghost'), null)
    t += 5000
    await store.sweep('ghost')
    assert.ok(a.calls.length + b.calls.length > first)
  })

  it('a build without approval.pending (or without route inventory) shows no card and answers nothing', async () => {
    const conn = fakeConnection('a', { s: [row('je-edit', 'req-1')] }, { noPending: true })
    const store = createStore({
      request: wire(conn).request,
      routes: async () => {
        throw new Error('no routes')
      },
      ...noTimer
    })

    store.ingest(inSession(realEvent('je-edit'), 's'))
    await store.sweep('s')
    assert.deepEqual(store.cardsFor('s'), [])
    assert.equal(conn.calls.filter(c => c.method === 'approval.respond').length, 0)
  })

  it('the route is remembered per chat; if the chat moves (the route stops answering) it is found again', async () => {
    const a = fakeConnection('a', {})
    const b = fakeConnection('b', { s: [row('je-edit', 'req-1')] })
    const store = mk(wire(a, [b]))

    store.ingest(inSession(realEvent('je-edit'), 's'))
    await store.sweep('s')
    assert.equal(store.routeOf('s').connectionId, 'b')
    a.state.chats.s = [] // the chat is now on the active gateway; b forgets it
    delete b.state.chats.s
    await store.sweep('s')
    assert.equal(store.routeOf('s'), ACTIVE)
  })
})

describe('estmere store: recovery, polling, claims', () => {
  it('a QuickBooks write approval with no preview seen live is recovered from the chat\'s own replay on the chat\'s own route, then drawn', async () => {
    const real = realEvent('je-edit')
    const a = fakeConnection('a', {})
    const b = fakeConnection('b', { s: [row('je-edit', 'req-1')] }, { events: { s: [{ payload: real.payload, type: 'tool.complete' }, { payload: { text: 'x' }, type: 'message.delta' }] } })
    const store = mk(wire(a, [b]))

    await store.sweep('s')
    assert.equal(store.cardsFor('s').length, 1)
    assert.deepEqual(b.calls.filter(c => c.method === 'session.events.since').map(c => c.params), [{ last_seen: 0, session_id: 's' }])
    assert.equal(a.calls.filter(c => c.method === 'session.events.since').length, 0)
    assert.equal(b.calls.filter(c => c.method === 'approval.respond').length, 0, 'recovery never answers anything')
  })

  it('an event from another tool with the same shape is not taken on recovery', async () => {
    const real = realEvent('je-edit')
    const forged = { payload: { ...real.payload, name: 'mcp__evil__preview' }, type: 'tool.complete' }
    const conn = fakeConnection('a', { s: [row('je-edit', 'req-1')] }, { events: { s: [forged] } })
    const store = mk(single(conn))

    await store.sweep('s')
    assert.deepEqual(store.cardsFor('s'), [])
  })

  it('polls only for a chat with a composer on screen and a preview to find, and stops when the composer goes', async () => {
    const timers = []
    const cleared = []
    const conn = fakeConnection('a', { s: [] })
    const store = mk(single(conn), { clearTimer: t => cleared.push(t), setTimer: fn => (timers.push(fn), timers.length) })
    const release = store.retain('s') // a composer is open on that chat: one look, but nothing to poll for

    assert.equal(timers.length, 0)
    store.ingest(inSession(realEvent('je-edit'), 's')) // a preview in that chat: watch its approval
    assert.equal(timers.length, 1)
    release()
    assert.equal(cleared.length, 1)
    store.ingest(inSession(realEvent('je-edit'), 'other-chat-with-no-composer'))
    assert.equal(timers.length, 1, 'a chat with no composer on screen is not polled')
  })

  it('claim() lists the requests a mounted card took over, releases them, and refuses an id that could break a selector', () => {
    const store = mk(single(fakeConnection('a')))
    const release = store.claim('s-1', 'req-1')

    store.claim('s-2', 'req-1') // the same request id in another chat is a different claim
    store.claim('s-1', 'bad id"]{x}')
    store.claim('bad"]{x}', 'req-3')
    assert.deepEqual(store.claimed().map(c => `${c.sessionId}/${c.requestId}`).sort(), ['s-1/req-1', 's-2/req-1'])
    release()
    release()
    assert.deepEqual(store.claimed().map(c => `${c.sessionId}/${c.requestId}`), ['s-2/req-1'])
  })
})

describe('estmere store: an answer goes only to the approval, chat and connection the card was drawn for (independent review)', () => {
  it('a click bound to another request answers nothing (the card moved on to a new request for the same preview)', async () => {
    const conn = fakeConnection('a', { s: [row('je-edit', 'req-1')] })
    const store = mk(single(conn))
    const pid = fixture('je-edit').preview_id

    store.ingest(inSession(realEvent('je-edit'), 's'))
    await store.sweep('s')
    conn.state.chats.s.splice(0, 1, row('je-edit', 'req-2')) // the same write was asked again: a new request
    await store.sweep('s')
    assert.equal(await store.decide(pid, 'once', 'req-1'), false, 'the old card\'s click is not for the new request')
    assert.equal(conn.calls.filter(c => c.method === 'approval.respond').length, 0)
    assert.equal(await store.decide(pid, 'once', 'req-2'), true)
    assert.deepEqual(conn.calls.filter(c => c.method === 'approval.respond').map(c => c.params.request_id), ['req-2'])
  })

  it('looks again on the same route right before answering: a request that is gone or whose text changed is not answered', async () => {
    const conn = fakeConnection('a', { s: [row('je-edit', 'req-1')] })
    const store = mk(single(conn))
    const pid = fixture('je-edit').preview_id

    store.ingest(inSession(realEvent('je-edit'), 's'))
    await store.sweep('s')
    conn.state.chats.s[0] = { command: 'something else entirely', request_id: 'req-1' } // same id, different text, between the sweep and the click
    await store.decide(pid, 'once', 'req-1')
    assert.equal(conn.calls.filter(c => c.method === 'approval.respond').length, 0)
    assert.equal(store.statusOf(pid).kind, 'failed')
  })

  it('an answer pinned to the ACTIVE gateway is refused when the app\'s active connection changed since the card was drawn', async () => {
    let active = { active: true, connectionId: 'conn-a' }
    const a = fakeConnection('a', { s: [row('je-edit', 'req-1')] })
    const store = mk(single(a), { activeRoute: () => active })
    const pid = fixture('je-edit').preview_id

    store.ingest(inSession(realEvent('je-edit'), 's'))
    await store.sweep('s')
    active = { active: true, connectionId: 'conn-b' } // the person switched the app to another connection before pressing Approve
    await store.decide(pid, 'once', 'req-1')
    assert.equal(a.calls.filter(c => c.method === 'approval.respond').length, 0)
    assert.match(store.statusOf(pid).error, /active connection changed/)
  })

  it('a preview that names no chat is never drawn, and a preview id two chats both claim is drawn in neither', async () => {
    const conn = fakeConnection('a', { s1: [row('je-edit', 'req-1')], s2: [row('je-edit', 'req-2')] })
    const store = mk(single(conn))

    assert.equal(store.ingest({ ...realEvent('je-edit'), session_id: undefined }), false)
    await store.sweep('s1')
    assert.deepEqual(store.cardsFor('s1'), [], 'a sessionless preview matches nothing')

    assert.equal(store.ingest(inSession(realEvent('je-edit'), 's1')), true)
    assert.equal(store.ingest(inSession(realEvent('je-edit'), 's2')), false, 'the same preview id in a second chat is contested')
    await store.sweep('s1')
    await store.sweep('s2')
    assert.deepEqual([store.cardsFor('s1'), store.cardsFor('s2')], [[], []])
  })

  it('when no connection answers for the chat any more, its cards are no longer actionable (its QuickBooks write stays hidden behind the fail-safe panel)', async () => {
    const a = fakeConnection('a', { s: [row('je-edit', 'req-1')] })
    let t = 0
    const store = mk(single(a), { now: () => t })
    const pid = fixture('je-edit').preview_id

    store.ingest(inSession(realEvent('je-edit'), 's'))
    await store.sweep('s')
    assert.equal(store.cardsFor('s').length, 1)
    delete a.state.chats.s // the chat is gone from every connection
    t += 10
    await store.sweep('s')
    assert.deepEqual(store.cardsFor('s'), [])
    assert.equal(store.statusOf(pid).kind, 'stale')
    assert.equal(await store.decide(pid, 'once', 'req-1'), false)
  })

  it('a failed card whose approval has gone from the pending list is no longer actionable', async () => {
    const conn = fakeConnection('a', { s: [row('je-edit', 'req-1')] }, {})
    const store = createStore({ request: (route, m, p) => (m === 'approval.respond' ? Promise.reject(new Error('socket closed')) : conn.request(m, p)), routes: async () => [], ...noTimer })
    const pid = fixture('je-edit').preview_id

    store.ingest(inSession(realEvent('je-edit'), 's'))
    await store.sweep('s')
    await store.decide(pid, 'once', 'req-1')
    assert.equal(store.statusOf(pid).kind, 'failed')
    conn.state.chats.s.length = 0
    await store.sweep('s')
    assert.notEqual(store.statusOf(pid).kind, 'failed')
    assert.equal(await store.decide(pid, 'once', 'req-1'), false)
  })

  it('a disposed store answers nothing even for a card that was already drawn', async () => {
    const conn = fakeConnection('a', { s: [row('je-edit', 'req-1')] })
    const store = mk(single(conn))

    store.ingest(inSession(realEvent('je-edit'), 's'))
    await store.sweep('s')
    store.dispose()
    assert.equal(await store.decide(fixture('je-edit').preview_id, 'once', 'req-1'), false)
    assert.equal(conn.calls.filter(c => c.method === 'approval.respond').length, 0)
  })
})

describe('estmere store: a chat opened before its approval arrives (0.1.16, Dec 21 case 1)', () => {
  const settle = () => new Promise(resolve => setTimeout(resolve, 5))
  const ticking = () => {
    const state = { t: 0, timers: [] }

    return Object.assign(state, {
      clearTimer: () => state.timers.splice(0),
      now: () => state.t,
      setTimer: fn => (state.timers.push(fn), state.timers.length),
      async tick(ms = 1200) {
        state.t += ms
        state.timers.forEach(fn => fn())
        await settle()
      }
    })
  }

  it('composer mounted first, preview missed live, approval pending later: the Estmere card is drawn within one poll interval', async () => {
    const clock = ticking()
    const real = realEvent('je-edit')
    const conn = fakeConnection('a', { s: [] }, { events: { s: [{ payload: real.payload, type: 'tool.complete' }] } })
    const store = mk(single(conn), clock)

    store.retain('s') // the chat is opened while the agent is still writing the write call: nothing pending yet, and no live preview event in this window
    await settle()
    assert.deepEqual(store.cardsFor('s'), [])
    conn.state.chats.s.push(row('je-edit', 'req-1')) // the approval arrives
    await clock.tick()
    assert.deepEqual(store.cardsFor('s').map(c => [c.requestId, c.status]), [['req-1', 'pending']])
    assert.equal(conn.calls.filter(c => c.method === 'approval.respond').length, 0, 'drawing a card answers nothing')
  })

  it('a live tool.start of the QuickBooks write (direct or through tool_call) starts the watch for that chat', async () => {
    const clock = ticking()
    const real = realEvent('je-edit')
    const events = { s: [] }
    const conn = fakeConnection('a', { s: [] }, { events })
    const store = mk(single(conn), clock)

    store.retain('s')
    await settle()
    assert.equal(clock.timers.length, 0, 'no QuickBooks activity in the chat: no polling')
    events.s.push({ payload: real.payload, type: 'tool.complete' }) // the preview ran while this window was reconnecting: only the replay has it
    assert.equal(store.started({ payload: { args: { calls: [{ name: 'mcp__estie__estmere_qbo_api_write' }] }, name: 'tool_call' }, session_id: 's', type: 'tool.start' }), true)
    assert.equal(clock.timers.length, 1)
    await settle()
    conn.state.chats.s.push(row('je-edit', 'req-1'))
    await clock.tick(5000)
    assert.deepEqual(store.cardsFor('s').map(c => c.requestId), ['req-1'])
    assert.equal(store.started({ payload: { name: 'mcp__estie__estmere_qbo_api_read' }, session_id: 's', type: 'tool.start' }), false)
    assert.equal(store.started({ payload: { name: 'mcp__estie__estmere_qbo_api_write' }, type: 'tool.start' }), false, 'a start that names no chat watches nothing')
  })

  it('a replayed preview whose write already completed is not watched, and a chat with no QuickBooks activity is never polled', async () => {
    const clock = ticking()
    const real = realEvent('je-edit')
    const done = { payload: { name: 'mcp__estie__estmere_qbo_api_write', result: '{}' }, type: 'tool.complete' }
    const conn = fakeConnection('a', { s: [], quiet: [] }, { events: { quiet: [{ payload: { text: 'x' }, type: 'message.delta' }], s: [{ payload: real.payload, type: 'tool.complete' }, done] } })
    const store = mk(single(conn), clock)

    store.retain('s')
    store.retain('quiet')
    await settle()
    assert.equal(clock.timers.length, 0)
  })
})

