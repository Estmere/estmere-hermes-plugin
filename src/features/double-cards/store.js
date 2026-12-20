// The state behind the Double approval card, with no React and no SDK (tested in plain Node). Same rules as the QuickBooks card's store:
//   - keyed to ONE chat (the chat whose composer it sits above), asked and answered on the connection that chat lives on;
//   - answers only with what the native card's buttons send: `approval.respond {session_id, request_id, choice: 'once' | 'deny', all: false}`, once, after a
//     click, for a request that is pending NOW with the very text the card was drawn from;
//   - reads with `approval.pending` and the read-only `session.events.since` only.
// What it adds: a name book filled from Double's own read results (live `tool.complete`, and the chat's replay when its composer opens), so ids read as names.
import { ACTIVE, isRequestId, isSessionId } from '../qbo-change-sets/store.js'
import { createNameBook, learnFrom, parseDoubleApproval } from './model.js'

const DBL_POLL_MS = 1500
const DBL_WATCH_MS = 15 * 60 * 1000
const DBL_SETTLE_MS = 6000
const DBL_BACKOFF_MS = [4000, 15000, 60000]
const DBL_MAX_CARDS = 48

const dblSameRoute = (a, b) => a === b || Boolean(a && b && a.active && b.active && (a.connectionId ?? null) === (b.connectionId ?? null))

/** A tool event that says Double is in play in that chat: a Double (or Estie-Double) tool by name, or a `tool_call` bridge call naming one. */
export function isDoubleActivity(payload) {
  if (!payload || typeof payload !== 'object') return false

  const name = typeof payload.name === 'string' ? payload.name : ''

  if (/^(mcp__double__|mcp__estie__estmere_double_)/.test(name)) return true

  if (name === 'tool_call') {
    try {
      return /"mcp__double__/.test(JSON.stringify(payload.args ?? payload.context ?? '').slice(0, 20000))
    } catch {
      return false
    }
  }

  return Array.isArray(payload.labels) && payload.labels.some(l => l && l.app === 'Double')
}

/**
 * @param {object} deps
 * @param {(route: object, method: string, params: object) => Promise<any>} deps.request
 * @param {() => object} [deps.activeRoute]
 * @param {() => Promise<object[]>} [deps.routes]
 * @param {() => boolean} [deps.gatewayOpen]
 */
export function createDoubleStore({ request, routes = async () => [], activeRoute = () => ACTIVE, gatewayOpen = () => true, setTimer = setInterval, clearTimer = clearInterval, now = Date.now, book = createNameBook() }) {
  const sessions = new Map() // sid -> {route, misses, retryAt, refs, until, recovered}
  const cards = new Map() // request id -> {sessionId, requestId, command, call, status, error, settledAt}
  const answered = new Set()
  const claims = new Map()
  const listeners = new Set()
  const sweeping = new Map()
  let version = 0
  let timer = null
  let disposed = false

  const bump = () => {
    version += 1
    listeners.forEach(fn => fn())
  }

  const session = sid => {
    if (!sessions.has(sid)) sessions.set(sid, { misses: 0, recovered: false, refs: 0, retryAt: 0, route: null, until: 0 })

    return sessions.get(sid)
  }

  const hasOpenCard = sid => [...cards.values()].some(c => c.sessionId === sid && (c.status === 'pending' || c.status === 'failed' || c.status === 'sending'))
  const wantsPolling = (sid, s) => !disposed && s.refs > 0 && (s.until > now() || hasOpenCard(sid))

  function ensureTimer() {
    if (timer || disposed || ![...sessions].some(([sid, s]) => wantsPolling(sid, s))) return

    timer = setTimer(() => {
      const live = [...sessions].filter(([sid, s]) => wantsPolling(sid, s))

      if (!live.length) return stopTimer()
      if (!gatewayOpen()) return

      for (const [sid] of live) void sweep(sid)
    }, DBL_POLL_MS)
  }

  function stopTimer() {
    if (timer) {
      clearTimer(timer)
      timer = null
    }
  }

  async function pendingRows(sid) {
    const s = session(sid)

    if (s.route) {
      try {
        const result = await request(s.route, 'approval.pending', { session_id: sid })

        return Array.isArray(result?.approvals) ? result.approvals : []
      } catch {
        s.route = null
      }
    }

    if (now() < s.retryAt) return null

    let candidates = [ACTIVE]

    try {
      candidates = candidates.concat(await routes())
    } catch {
      // the active gateway only
    }

    for (const route of candidates) {
      try {
        const result = await request(route, 'approval.pending', { session_id: sid })

        s.route = route.active ? activeRoute() : route
        s.misses = 0
        s.retryAt = 0

        return Array.isArray(result?.approvals) ? result.approvals : []
      } catch {
        // not this connection
      }
    }

    s.retryAt = now() + DBL_BACKOFF_MS[Math.min(s.misses, DBL_BACKOFF_MS.length - 1)]
    s.misses += 1

    return null
  }

  async function pass(sid) {
    const rows = await pendingRows(sid)

    if (disposed) return

    let changed = false

    if (rows === null) {
      for (const card of cards.values()) {
        if (card.sessionId === sid && (card.status === 'pending' || card.status === 'failed')) {
          card.status = 'stale'
          card.settledAt = now()
          changed = true
        }
      }

      if (changed) bump()

      return
    }

    const live = new Set()

    for (const row of rows) {
      const id = row?.request_id

      if (!isRequestId(id) || answered.has(id)) continue

      const call = parseDoubleApproval(row.command)

      if (!call) continue

      live.add(id)

      if (!cards.has(id)) {
        cards.set(id, { call, command: row.command, error: undefined, requestId: id, sessionId: sid, settledAt: 0, status: 'pending' })
        changed = true

        while (cards.size > DBL_MAX_CARDS) cards.delete(cards.keys().next().value)
      }
    }

    for (const card of cards.values()) {
      if (card.sessionId === sid && (card.status === 'pending' || card.status === 'failed') && !live.has(card.requestId)) {
        card.status = 'answered'
        card.settledAt = now()
        changed = true
      }
    }

    if (changed) bump()
  }

  function sweep(sid) {
    if (sweeping.has(sid)) return sweeping.get(sid)
    if (disposed || !sid || !gatewayOpen()) return Promise.resolve()

    const run = pass(sid).finally(() => sweeping.delete(sid))

    sweeping.set(sid, run)

    return run
  }

  /** Names from this chat's own replay (the reads it ran before this window saw them), once per chat. */
  async function recover(sid) {
    const s = session(sid)

    if (disposed || s.recovered || !s.route) return 0

    s.recovered = true

    let learned = 0

    try {
      let result = await request(s.route, 'session.events.since', { last_seen: 0, session_id: sid })

      if (result?.snapshot_required === true && typeof result.replay_epoch === 'string' && result.replay_epoch.length <= 200 && !result.events?.length) {
        result = await request(s.route, 'session.events.since', { last_seen: 0, replay_epoch: result.replay_epoch, session_id: sid })
      }

      for (const event of Array.isArray(result?.events) ? result.events : []) {
        if (event && event.type === 'tool.complete' && event.payload && !event.payload.is_error) learned += learnFrom(book, event.payload.name, event.payload.result) > 0 ? 1 : 0
      }
    } catch {
      // an older server without the replay: live reads only
    }

    if (learned) bump()

    return learned
  }

  function watch(sid) {
    const s = session(sid)

    s.until = now() + DBL_WATCH_MS
    ensureTimer()
    if (s.refs > 0) void sweep(sid)
  }

  /** A live tool event (any chat): learn names from a Double read; note Double activity so that chat's approvals are watched. */
  function ingest(event) {
    const payload = event && typeof event === 'object' ? event.payload : null
    const sid = typeof event?.session_id === 'string' && isSessionId(event.session_id) ? event.session_id : null

    if (!payload) return false

    let learned = false

    if (event.type === 'tool.complete' && !payload.is_error) learned = learnFrom(book, payload.name, payload.result) > 0
    if (learned) bump()
    if (sid && isDoubleActivity(payload)) watch(sid)

    return learned
  }

  async function respond(requestId, choice) {
    const card = cards.get(requestId)
    const route = sessions.get(card.sessionId)?.route

    card.status = 'sending'
    card.error = undefined
    answered.add(requestId)
    bump()

    try {
      if (disposed) throw new Error('The plugin was reloaded: answer on the approval card.')
      if (!route) throw new Error('This chat is not reachable from here right now.')
      if (route.active && !dblSameRoute(route, activeRoute())) throw new Error('The active connection changed since this card was drawn: answer on the approval card.')

      const fresh = await request(route, 'approval.pending', { session_id: card.sessionId })
      const still = (Array.isArray(fresh?.approvals) ? fresh.approvals : []).some(r => r?.request_id === requestId && r.command === card.command)

      if (!still) {
        card.status = 'failed'
        card.error = 'That approval is no longer waiting (it may have been answered on the approval card).'
        card.settledAt = now()
        bump()

        return
      }

      const result = await request(route, 'approval.respond', { all: false, choice, request_id: requestId, session_id: card.sessionId })
      const resolved = result && typeof result === 'object' ? Number(result.resolved) : 0

      card.status = resolved > 0 ? (choice === 'once' ? 'approved' : 'rejected') : 'failed'
      card.error = resolved > 0 ? undefined : 'That approval is no longer waiting (it may have been answered on the approval card).'
      card.settledAt = now()
    } catch (error) {
      answered.delete(requestId)
      card.status = 'failed'
      card.error = error instanceof Error ? error.message : String(error)
    }

    bump()
  }

  const visible = card => card.status === 'pending' || card.status === 'sending' || card.status === 'failed' || ((card.status === 'approved' || card.status === 'rejected') && now() - card.settledAt < DBL_SETTLE_MS)

  return {
    book,
    ingest,
    recover,
    sweep,

    cardsFor: sid => [...cards.values()].filter(card => card.sessionId === sid && visible(card)).map(card => ({ ...card })),
    statusOf: requestId => {
      const card = cards.get(requestId)

      return card ? { error: card.error, kind: card.status } : { kind: 'none' }
    },
    routeOf: sid => sessions.get(sid)?.route ?? null,

    decide(requestId, choice) {
      const card = cards.get(requestId)

      if (disposed || !card || (choice !== 'once' && choice !== 'deny') || (card.status !== 'pending' && card.status !== 'failed')) return Promise.resolve(false)

      return respond(requestId, choice).then(() => true)
    },

    /** This chat's composer is on screen: look now, learn the names its reads returned, and keep looking while Double is in play there. */
    retain(sid) {
      if (!sid) return () => {}

      const s = session(sid)

      s.refs += 1
      ensureTimer()
      void sweep(sid).then(() => recover(sid))

      let released = false

      return () => {
        if (released) return
        released = true
        s.refs = Math.max(0, s.refs - 1)
        if (![...sessions].some(([id, x]) => wantsPolling(id, x))) stopTimer()
      }
    },

    claim(sessionId, requestId) {
      if (!isSessionId(sessionId) || !isRequestId(requestId)) return () => {}

      const key = `${sessionId}\u0000${requestId}`

      claims.set(key, (claims.get(key) ?? 0) + 1)
      bump()

      let released = false

      return () => {
        if (released) return
        released = true
        claims.set(key, (claims.get(key) ?? 1) - 1)
        if ((claims.get(key) ?? 0) <= 0) claims.delete(key)
        bump()
      }
    },
    claimed: () =>
      [...claims.keys()].map(key => {
        const [sessionId, requestId] = key.split('\u0000')

        return { requestId, sessionId }
      }),

    dispose() {
      disposed = true
      stopTimer()
      listeners.clear()
      claims.clear()
    },
    subscribe: fn => (listeners.add(fn), () => listeners.delete(fn)),
    snapshot: () => version
  }
}
