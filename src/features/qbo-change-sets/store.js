// The state behind the QuickBooks change-set card, with no React and no SDK in it (the feature hands it three functions), so it is tested in plain Node.
//
// The card belongs to ONE chat: the chat whose composer it sits above. Everything here is keyed by that chat's runtime session id and answered on the
// connection that chat lives on, never on whatever chat or connection happens to be focused or active in the app.
//
// previews   what the Estie gateway returned for estmere_qbo_api_preview, by preview_id (from the `tool.complete` event of the chat it ran in; memory only)
// cards      the approvals Hermes is asking about right now, found with `approval.pending` for the chat and tied to a preview by the gateway's exact text
// claims     the approval requests a mounted card has taken over (the native card for exactly those is hidden by the feature; see hide-native.js)
// fail safe  every QuickBooks write approval of a chat (listed by approval.pending, or just asked) keeps its native card hidden: approved with only
//            {preview_id, fingerprint}, the native card never shows the change. One no card vouches for gets a panel whose only answer is Reject.
//
// Answering uses only RPCs the Desktop already has: `approval.pending`, `approval.respond` {session_id, request_id, choice, all:false} (what the native card's
// buttons send) and the read-only `session.events.since`. One approval is answered at most once, only when its text is the very text the gateway made for that
// preview, only after the person pressed Approve or Reject on the card for it, and only through the route that answered `approval.pending` for that chat.

import { isApprovalByFingerprint, isApprovalFor, previewFromEvent, previewIdNamed, WRITE_TOOL_LINE } from './model.js'

/** A bundle's approval text: its first line, as the gateway writes it (qbo_bundle.render), on a line of its own. */
const bundleApproval = command => typeof command === 'string' && /^QUICKBOOKS CHANGE BUNDLE /m.test(command)
const isBundle = preview => preview?.wire?.ledger?.layout === 'bundle'
import { fetchedFilesIn } from './review-files.js'
import { createCardPages, leaveReloadGuard, takeReloadGuard } from './card-pages.js'

export const MAX_KEPT = 48
export const RECOVER_TRIES = 3
export const SETTLE_MS = 6000
const RECOVER_GAP_MS = 4000
const POLL_MS = 1200
const POLL_BUDGET_MS = 30 * 60 * 1000 // the gateway keeps a preview 30 minutes (PREVIEW_TTL_SECONDS)
const RECOVER_KEPT = 64 // request ids whose recovery tries are remembered per chat
const NO_ROUTE_BACKOFF_MS = [4000, 15000, 60000]
// RJ, Dec 26: the native card flashed before the Estmere card replaced it. A QuickBooks write's native card is hidden from its approval.request on; for
// this long the composer says the card is being prepared (recovery may still find the preview). Fail safe (Dec 28): every QuickBooks write is approved with
// {preview_id, fingerprint} only, so the native card never shows the change and is never the approval. A write approval no Estmere card vouches for keeps
// its native card hidden after the grace too, and the composer shows a panel whose only button is Reject (failSafeFor / rejectUnvouched).
export const GRACE_MS = 15000

/** The route `host.request` uses: the app's active gateway. Any other route is a descriptor from `host.profileRoutes()`. */
export const ACTIVE = Object.freeze({ active: true })

const REQUEST_ID_RE = /^[A-Za-z0-9_-]{1,120}$/
export const isRequestId = value => typeof value === 'string' && REQUEST_ID_RE.test(value)
const SESSION_ID_RE = /^[A-Za-z0-9_.-]{1,120}$/
export const isSessionId = value => typeof value === 'string' && SESSION_ID_RE.test(value)

/** The same connection: an `ACTIVE` route is the same only while the app's active gateway is still the one that answered. */
const WRITE_TOOL = 'mcp__estie__estmere_qbo_api_write'

/** A tool event of the gateway's QuickBooks write: the tool by its exact wire name, or a `tool_call` bridge call naming it. */
export function isQboWrite(payload) {
  if (!payload || typeof payload !== 'object') return false
  if (payload.name === WRITE_TOOL) return true
  if (payload.name !== 'tool_call') return false

  try {
    return JSON.stringify(payload.args ?? payload.context ?? '').slice(0, 20000).includes(`"${WRITE_TOOL}"`)
  } catch {
    return false
  }
}

const sameRoute = (a, b) => a === b || Boolean(a && b && a.active && b.active && (a.connectionId ?? null) === (b.connectionId ?? null))

/**
 * @param {object} deps
 * @param {(route: object, method: string, params: object) => Promise<any>} deps.request  one JSON-RPC on a route (`ACTIVE` = `host.request`, else `host.requestProfile`)
 * @param {() => object} [deps.activeRoute]   the route record of the active gateway right now (its connection id, when the app knows it): an approval is pinned to it
 * @param {() => Promise<object[]>} [deps.routes]   the other routes this Desktop has (`host.profileRoutes`): asked only when the active gateway does not know a chat
 * @param {() => boolean} [deps.gatewayOpen]
 * @param {typeof setInterval} [deps.setTimer]
 * @param {typeof clearInterval} [deps.clearTimer]
 * @param {() => number} [deps.now]
 */
export function createStore({ request, routes = async () => [], activeRoute = () => ACTIVE, gatewayOpen = () => true, setTimer = setInterval, clearTimer = clearInterval, now = Date.now, later = setTimeout, canDraw = () => true, holder = globalThis, pages = createCardPages({ holder, now }) }) {
  // holder: where a reload hand-over is left and taken (the window; card-pages.js). pages: where the person was on each card (survives a plugin reload).
  // canDraw(wire): whether the card can be drawn from this preview and trusted (the feature passes ui.js `assess`). A preview it cannot draw never becomes a
  // card, and its approval gets the fail-safe panel.
  const previews = new Map() // preview_id -> {wire, session: string | null}
  const cards = new Map() // preview_id -> {sessionId, requestId, status, choice, error, settledAt}
  const sessions = new Map() // session id -> {route, misses, retryAt, refs, until, recoverByRequest, recoverAt, lookedAt, cursor}
  const answered = new Set() // request_ids being answered or answered by this store (never answered twice)
  const done = new Set() // request_ids this store answered and the gateway resolved: their native card is gone
  const claims = new Map() // request_id -> number of mounted cards holding it
  // Fail safe. Keys are `${sid}\u0000${request_id}`.
  const asks = new Map() // key -> {at, seq}: a QuickBooks write's approval.request (at: ms; seq: the passes of that chat started before it)
  const writes = new Map() // session id -> Set of the QuickBooks write request ids pending at its last pass that a route answered
  const unreachable = new Set() // session ids whose last pass found no route
  const firstSeen = new Map() // key -> ms a pass first listed it
  const checked = new Set() // keys a whole pass (recovery included) listed and could not draw: no longer "preparing"
  const rejects = new Map() // key -> {status: 'sending' | 'rejected' | 'failed', error, settledAt}: the fail-safe panel's Reject
  const listeners = new Set()
  let version = 0
  let timer = null
  const sweeping = new Map() // session id -> promise
  const mismatches = new Map() // session id -> the request ids (space-joined) of its QuickBooks write approvals whose text matches none of its previews
  const fetched = new Map() // session id -> the files estie_fetch.py reported saving in that chat ([{path, name, size, sha256}], oldest first)
  let disposed = false

  const bump = () => {
    version += 1
    listeners.forEach(fn => fn())
  }

  const session = sid => {
    if (!sessions.has(sid)) {
      // recoverByRequest: unmatched request_id -> recovery tries (each new approval gets its own RECOVER_TRIES). cursor: this chat's replay position on
      // s.route ({key, epoch, lastSeen, open}), so a later replay asks only for the events after it.
      // started / okSeq: passes started, and the latest started pass a route answered (an ask is dropped only once a pass after it no longer lists it).
      sessions.set(sid, { cursor: null, lookedAt: -Infinity, misses: 0, okSeq: 0, recoverAt: 0, recoverByRequest: new Map(), refs: 0, retryAt: 0, route: null, started: 0, until: 0 })
    }

    return sessions.get(sid)
  }

  const wantsPolling = s => !disposed && (s.refs > 0 && s.until > now())

  function ensureTimer() {
    if (!timer && !disposed && [...sessions.values()].some(wantsPolling)) {
      timer = setTimer(() => {
        const live = [...sessions].filter(([, s]) => wantsPolling(s))

        if (!live.length || !gatewayOpen()) {
          if (!live.length) stopTimer()

          return
        }

        for (const [sid] of live) void sweep(sid)
      }, POLL_MS)
    }
  }

  function stopTimer() {
    if (timer) {
      clearTimer(timer)
      timer = null
    }
  }

  /** The route whose gateway holds this chat, found by asking `approval.pending` for it: the active gateway first, then the other routes. null when none knows it. */
  async function pendingRows(sid) {
    const s = session(sid)

    if (s.route) {
      try {
        const result = await request(s.route, 'approval.pending', { session_id: sid })

        return Array.isArray(result?.approvals) ? result.approvals : []
      } catch {
        s.route = null // the chat moved or its socket was replaced: look again
      }
    }

    if (now() < s.retryAt) {
      return null
    }

    // Every candidate is asked at once, so a dead or wrong connection no longer holds up the right one. The active gateway wins when it answers;
    // otherwise the first other route to answer does.
    const ask = route => Promise.resolve().then(() => request(route, 'approval.pending', { session_id: sid })).then(result => ({ result, route }))
    const activeAtAsk = activeRoute() // the connection the ACTIVE probe goes to, taken now: the app may switch while the other routes are listed
    const first = ask(ACTIVE)
    let others = []

    first.catch(() => {})

    try {
      others = ((await routes()) ?? []).map(ask)
    } catch {
      // No route inventory on this Desktop: the active gateway is the only candidate.
    }

    others.forEach(p => p.catch(() => {}))

    let hit = await first.catch(() => null)

    if (!hit && others.length) {
      hit = await Promise.any(others).catch(() => null)
    }

    if (hit) {
      s.route = hit.route.active ? activeAtAsk : hit.route // pinned to the connection that answered, not to whichever gateway is active later
      s.misses = 0
      s.retryAt = 0

      return Array.isArray(hit.result?.approvals) ? hit.result.approvals : []
    }

    s.retryAt = now() + NO_ROUTE_BACKOFF_MS[Math.min(s.misses, NO_ROUTE_BACKOFF_MS.length - 1)]
    s.misses += 1

    return null
  }

  // Previews of this chat whose text the approval holds. Two with the same text (the agent re-previewed the same change) are narrowed to the one whose
  // preview_id the write call names in its Arguments; if it names none or several of them, the native card stays.
  // the approval holds this preview's text, or (a long set, gateway option 1) names exactly this preview's id and fingerprint and nothing else
  // Matching never depends on the text's length: the text form holds the preview's text, the fingerprint form names exactly its id and fingerprint.
  const approves = (command, previewId, p) => isApprovalFor(command, p.wire.text) || isApprovalByFingerprint(command, previewId, p.wire)
  const drawable = new WeakMap() // wire -> canDraw(wire), asked once per preview
  const mayDraw = wire => {
    if (!drawable.has(wire)) {
      let ok = false

      try {
        ok = canDraw(wire) === true
      } catch {
        ok = false
      }

      drawable.set(wire, ok)
    }

    return drawable.get(wire)
  }
  const candidatesFor = (sid, command) => [...previews].filter(([id, p]) => p.session === sid && approves(command, id, p))
  // Review of c141258 (P1-2): a bundle's text holds each set's card text verbatim, so a bundle's approval also "contains" a single set's preview. When the call
  // names a preview_id, only that preview may be drawn, even when it is the only match; a named preview not seen here leaves the native card (and recovery
  // reads the chat's replay for it).
  //
  // Review round 2: core cuts the Arguments block to 1,200 characters in the call's own order, so a bundle's call with `change_set` first names no preview.
  // An approval whose text has a `QUICKBOOKS CHANGE BUNDLE ` line is then only ever a bundle preview's (never a set inside it, which its text also holds).
  const narrowed = (matches, command) => {
    const named = previewIdNamed(command)

    if (named) return matches.filter(([previewId]) => previewId === named)
    if (bundleApproval(command)) return matches.filter(([, p]) => isBundle(p))

    return matches
  }
  /** The preview a card may answer for this approval text: the one it names, else (no readable name) a bundle for a bundle's text, else any. */
  const mayAnswer = (command, previewId, preview) => {
    const named = previewIdNamed(command)

    return named ? named === previewId : !bundleApproval(command) || isBundle(preview)
  }
  /** The call names a preview this chat has not seen (yet), or is a bundle's with no bundle seen: the native card stays and the replay is read for it. */
  const namesUnseen = command => {
    const named = previewIdNamed(command)

    return named ? !previews.has(named) : bundleApproval(command)
  }

  /** One pass for one chat: read its pending approvals, tie each to exactly one preview, note the ones answered elsewhere. */
  async function pass(sid, mayRecover) {
    const seq = ++session(sid).started
    const rows = await pendingRows(sid)

    if (disposed) {
      return
    }

    if (rows === null) {
      // No connection answers for this chat any more: nothing here can be answered, so no card stays actionable. Its QuickBooks writes keep their native
      // card hidden (it shows only preview_id and fingerprint) and the fail-safe panel says this chat cannot be answered from here.
      let lost = false

      if (!unreachable.has(sid)) {
        unreachable.add(sid)
        lost = true
      }

      for (const card of cards.values()) {
        if (card.sessionId === sid && (card.status === 'pending' || card.status === 'failed')) {
          card.status = 'stale'
          card.settledAt = now()
          lost = true
        }
      }

      if (mismatches.delete(sid)) lost = true
      if (lost) bump()

      return
    }

    const s0 = session(sid)

    s0.okSeq = Math.max(s0.okSeq, seq)
    if (unreachable.delete(sid)) bump()
    noteWrites(sid, rows)

    const unmatched = match(sid, rows)

    // A write approval matching no preview seen here: read the chat's replay for its preview, then match again against the rows already read (no second
    // approval.pending; the answer itself still looks again first, in respond()). Those rows may have changed while the replay was read, so the chat is
    // kept on the poll: the next pass (POLL_MS) corrects a card drawn from them.
    if (unmatched.length && mayRecover && (await recover(sid, unmatched)) && !disposed) {
      match(sid, rows)

      const s = session(sid)

      s.until = Math.max(s.until, now() + POLL_BUDGET_MS)
      ensureTimer()
    }

    // The pass (and its first recovery) is over: a write it listed that no card vouches for is no longer "preparing", it is blocked.
    let blocked = false

    for (const rid of writes.get(sid) ?? []) {
      const key = `${sid}\u0000${rid}`

      if (!checked.has(key) && !vouched(sid, rid)) {
        checked.add(key)
        blocked = true
      }
    }

    if (blocked) bump()
  }

  /** The QuickBooks write approvals this pass listed for the chat (any text form, being answered by us or not). */
  function noteWrites(sid, rows) {
    const next = new Set(rows.filter(row => isRequestId(row?.request_id) && typeof row.command === 'string' && WRITE_TOOL_LINE.test(row.command)).map(row => row.request_id))
    const prev = writes.get(sid) ?? new Set()
    const changed = next.size !== prev.size || [...next].some(rid => !prev.has(rid))

    for (const rid of next) {
      const key = `${sid}\u0000${rid}`

      if (!firstSeen.has(key)) firstSeen.set(key, now())
    }

    for (const rid of prev) {
      if (!next.has(rid)) {
        const key = `${sid}\u0000${rid}`

        firstSeen.delete(key)
        checked.delete(key)
        if (rejects.get(key)?.status !== 'rejected') rejects.delete(key)
      }
    }

    if (next.size) writes.set(sid, next)
    else writes.delete(sid)
    if (changed) bump()
  }

  /** An Estmere card answers this request: drawn, matched, not gone stale. */
  const vouched = (sid, rid) => [...cards.values()].some(card => card.sessionId === sid && card.requestId === rid && !card.gone && (card.status === 'pending' || card.status === 'sending' || card.status === 'failed'))

  /** An approval.request is kept until GRACE_MS is over AND a pass started after it answered without listing it (then it was answered elsewhere). */
  const askHolds = (sid, a) => now() < a.at + POLL_BUDGET_MS && (now() < a.at + GRACE_MS || (sessions.get(sid)?.okSeq ?? 0) <= a.seq)

  /** The QuickBooks write requests of a chat whose native card stays hidden: listed by its last pass or just asked, and not resolved by this store. */
  function guarded(sid) {
    const out = new Set(writes.get(sid) ?? [])

    for (const [key, a] of asks) {
      const [askSid, rid] = key.split('\u0000')

      if (done.has(rid) || !askHolds(askSid, a)) asks.delete(key)
      else if (askSid === sid) out.add(rid)
    }

    for (const rid of out) if (done.has(rid)) out.delete(rid)

    return out
  }

  /** The fail-safe entries of a chat: its QuickBooks writes no card vouches for (and a just-rejected one, for SETTLE_MS). */
  function failSafeFor(sid) {
    if (!sid) return []

    const out = []

    for (const rid of guarded(sid)) {
      if (vouched(sid, rid)) continue

      const key = `${sid}\u0000${rid}`
      const first = Math.min(asks.get(key)?.at ?? Infinity, firstSeen.get(key) ?? Infinity)
      const r = rejects.get(key)
      const phase = unreachable.has(sid) ? 'unreachable' : !checked.has(key) && now() < first + GRACE_MS ? 'preparing' : 'blocked'

      out.push({ error: r?.error, phase, requestId: rid, status: r?.status ?? 'idle' })
    }

    for (const [key, r] of rejects) {
      const [rSid, rid] = key.split('\u0000')

      if (r.status !== 'rejected') continue
      if (now() - r.settledAt >= SETTLE_MS) rejects.delete(key)
      else if (rSid === sid) out.push({ error: undefined, phase: 'settled', requestId: rid, status: 'rejected' })
    }

    return out
  }

  /** Tie this chat's pending rows to its previews (cards, answered-elsewhere, mismatches). Returns the request ids of write approvals matching no preview. */
  function match(sid, rows) {
    const live = new Map() // preview_id -> request_id
    const unmatched = [] // QuickBooks write approvals of this chat that match none of this chat's previews
    const unseen = [] // write approvals naming a preview this chat has not seen, whose text another preview's text is part of
    let changed = false

    for (const row of rows) {
      const id = row?.request_id

      if (!isRequestId(id) || answered.has(id)) {
        continue
      }

      const matches = candidatesFor(sid, row.command)

      // a preview the card cannot draw faithfully (canDraw) is never a card: its approval is left to the fail-safe panel, never to the native card
      const chosen = narrowed(matches, row.command)
      const drawn = chosen.filter(([, p]) => mayDraw(p.wire))

      if (chosen.length === 1 && drawn.length === 1) {
        live.set(chosen[0][0], id) // two same-text previews the call does not tell apart are ambiguous: left to the fail-safe panel
      } else if (chosen.length === 1) {
        // drawn nowhere: not a mismatch (the text is the preview's), nothing to recover
      } else if (matches.length === 0 && typeof row.command === 'string' && WRITE_TOOL_LINE.test(row.command)) {
        unmatched.push(id)
      } else if (chosen.length === 0 && namesUnseen(row.command)) {
        unseen.push(id) // its text is inside another preview's (a set inside a bundle): not a mismatch, but the named preview is looked for
      }
    }

    // A write whose text is not the text of any preview this chat made is refused by the gateway (change_set_mismatch). Only said when this chat HAS a
    // preview to compare with; the native card stays, nothing is drawn, claimed or answered for it.
    // A request not matched yet keeps its provisional hide until GRACE_MS runs out: recovery (the chat's replay) may still find its preview, which is the
    // slow case the hide is for. One that never matches gets its native card back when the grace ends.
    const hasPreview = [...previews.values()].some(p => p.session === sid)
    const differs = hasPreview ? [...unmatched].sort().join(' ') : ''
    changed = changed || (mismatches.get(sid) ?? '') !== differs

    if (differs) mismatches.set(sid, differs)
    else mismatches.delete(sid)

    for (const [previewId, requestId] of live) {
      const card = cards.get(previewId)

      if (!card || card.requestId !== requestId) {
        cards.set(previewId, { choice: null, error: undefined, requestId, sessionId: sid, settledAt: 0, status: 'pending' })
        changed = true
      }
    }

    for (const [previewId, card] of cards) {
      if (card.sessionId === sid && (card.status === 'pending' || card.status === 'failed') && live.get(previewId) !== card.requestId) {
        card.status = 'answered' // gone from the pending list without our click: answered on the native card, timed out or cancelled
        card.settledAt = now()
        changed = true
      }
    }

    if (changed) {
      bump()
    }

    // both kinds go to recovery (the replay may carry the preview); only `unmatched` is ever shown as a mismatch
    return [...unmatched, ...unseen]
  }

  function sweep(sid) {
    if (sweeping.has(sid)) {
      return sweeping.get(sid)
    }

    if (disposed || !sid || !gatewayOpen()) {
      return Promise.resolve()
    }

    const run = pass(sid, true).finally(() => {
      sweeping.delete(sid)
    })

    sweeping.set(sid, run)

    return run
  }

  /** The review files `estie_fetch.py` saved in a chat, read from any `tool.complete` of that chat (the card's Preview PDF / Download CSV buttons use them). */
  function noteFetched(event) {
    const sid = typeof event?.session_id === 'string' && isSessionId(event.session_id) ? event.session_id : null
    const found = sid ? fetchedFilesIn(event?.payload) : []

    if (!found.length) return false

    const list = (fetched.get(sid) ?? []).filter(f => !found.some(n => n.path === f.path))

    fetched.set(sid, [...list, ...found].slice(-24))
    bump()

    return true
  }

  /** Keep a preview the gateway returned (from a `tool.complete` event of a chat), and watch that chat's approvals for a while. */
  function ingest(event) {
    noteFetched(event)

    const preview = previewFromEvent(event)

    if (!preview) {
      return false
    }

    const sid = typeof event?.session_id === 'string' && isSessionId(event.session_id) ? event.session_id : null

    // A preview belongs to the chat it ran in. One that names no chat, or an id two chats both claim, is never drawn: the native card stays the approval.
    if (!sid || !keep(preview.previewId, sid)) {
      return false
    }

    previews.delete(preview.previewId)
    previews.set(preview.previewId, { session: sid, wire: preview.wire })

    while (previews.size > MAX_KEPT) {
      const oldest = previews.keys().next().value

      previews.delete(oldest)
      cards.delete(oldest)
    }

    watch(sid)
    bump()

    return true
  }

  const contested = new Set() // preview ids two chats both claimed

  function keep(previewId, sid) {
    if (contested.has(previewId)) return false

    const held = previews.get(previewId)

    if (held && held.session !== sid) {
      contested.add(previewId)
      previews.delete(previewId)
      cards.delete(previewId)
      bump()

      return false
    }

    return true
  }

  /** A preview was just made in this chat: look for its approval for the next 30 minutes (a preview lives that long). */
  function watch(sid) {
    const s = session(sid)

    s.until = now() + POLL_BUDGET_MS
    ensureTimer()
    void sweep(sid)
  }

  // A preview this window never saw live (the app was reopened or reconnected, the chat was opened late, an event was dropped) is fetched from the server's
  // own replay of that chat's events: `session.events.since`, the read-only RPC the app itself uses to catch up after a reconnect. Only `tool.complete`
  // events of the exact preview tool are kept, by the same rule as a live one, so what is drawn is still what the gateway returned. A few tries per approval
  // request (RECOVER_TRIES for each unmatched request_id): every new approval in a chat recovers, however many came before; one broken request stops asking.
  async function recover(sid, requestIds = []) {
    const s = session(sid)

    if (disposed || !s.route) {
      return false
    }

    const tries = s.recoverByRequest
    const due = requestIds.filter(id => (tries.get(id) ?? 0) < RECOVER_TRIES)
    const fresh = due.some(id => !tries.has(id))

    // A request never tried is recovered at once; retries of ones already tried wait RECOVER_GAP_MS.
    if (!due.length || (!fresh && now() - s.recoverAt < RECOVER_GAP_MS)) {
      return false
    }

    s.recoverAt = now()

    for (const id of due) {
      const n = (tries.get(id) ?? 0) + 1

      tries.delete(id)
      tries.set(id, n)
    }

    while (tries.size > RECOVER_KEPT) tries.delete(tries.keys().next().value)

    return (await replay(sid)).found
  }

  const routeKey = route => {
    if (!route) return ''
    if (route.active) return `active\u0000${route.connectionId ?? ''}`

    try {
      const { _conn, ...plain } = route // (the tests hang their fake connection on the route record)

      return `route\u0000${JSON.stringify(plain)}`
    } catch {
      return ''
    }
  }

  const isEpoch = value => typeof value === 'string' && value.length > 0 && value.length <= 200

  // The chat's own replay, read from where the last read of it on this route stopped. Hermes v1.0.3 `session.events.since` (gateway/session_events.py::since)
  // takes {replay_epoch, last_seen} and answers the frames after last_seen (each with its `seq`) plus `replay_epoch`, or `snapshot_required` with no events
  // when the epoch or cursor is not current (a restart, a truncated window): then it is read once more from 0 with the epoch it just named. The previews in
  // it are kept (`found`), and `open` says the last preview seen in this chat has no QuickBooks write completed after it (its approval may still be coming).
  async function replay(sid) {
    const s = session(sid)
    let found = false
    const key = routeKey(s.route)

    if (!s.cursor || s.cursor.key !== key) {
      s.cursor = { epoch: null, key, lastSeen: 0, open: false } // a new route: its replay starts from 0
    }

    const cursor = s.cursor
    const ask = (epoch, lastSeen) => request(s.route, 'session.events.since', epoch ? { last_seen: lastSeen, replay_epoch: epoch, session_id: sid } : { last_seen: lastSeen, session_id: sid })

    try {
      let result = await ask(cursor.epoch, cursor.lastSeen)

      if (result?.snapshot_required === true && !result.events?.length) {
        cursor.epoch = null
        cursor.lastSeen = 0
        cursor.open = false

        if (isEpoch(result.replay_epoch)) {
          result = await ask(result.replay_epoch, 0)
        }
      }

      const events = Array.isArray(result?.events) ? result.events : []

      for (const event of events) {
        if (event && event.type === 'tool.complete') {
          noteFetched({ payload: event.payload, session_id: sid })

          if (ingestQuiet({ payload: event.payload, session_id: sid, type: 'tool.complete' })) {
            found = true
            cursor.open = true
          } else if (isQboWrite(event.payload)) {
            cursor.open = false
          }
        }
      }

      // Only a current answer moves the cursor; a server that does not number its frames keeps reading from 0 (as before 0.1.20).
      if (result && result.snapshot_required !== true && isEpoch(result.replay_epoch)) {
        cursor.epoch = result.replay_epoch
        cursor.lastSeen = Math.max(cursor.lastSeen, ...events.map(e => e?.seq).filter(n => Number.isInteger(n) && n >= 0))
      }
    } catch {
      // An older server without the method: the live event (or the native card) is all there is.
    }

    return { found, open: cursor.open }
  }

  // A chat whose composer just opened, with no preview known for it here: its replay may hold one this window never saw live (the chat was opened late,
  // the app reconnected). If the last one still waits for its write, watch the chat for that approval. Once per opening, at most every RECOVER_GAP_MS.
  async function lookBack(sid) {
    const s = session(sid)

    if (disposed || s.refs <= 0 || !s.route || wantsPolling(s) || [...previews.values()].some(p => p.session === sid) || now() - s.lookedAt < RECOVER_GAP_MS) {
      return
    }

    s.lookedAt = now()

    if ((await replay(sid)).open && !disposed && s.refs > 0) {
      watch(sid)
    }
  }

  // Ingest without starting another watch/sweep (recover() runs inside a sweep).
  function ingestQuiet(event) {
    const preview = previewFromEvent(event)

    if (!preview) {
      return false
    }

    if (!keep(preview.previewId, event.session_id)) {
      return false
    }

    previews.delete(preview.previewId)
    previews.set(preview.previewId, { session: event.session_id, wire: preview.wire })
    bump()

    return true
  }

  async function respond(previewId, choice) {
    const card = cards.get(previewId)
    const route = sessions.get(card.sessionId)?.route

    if (done.has(card.requestId)) return

    card.status = 'sending'
    card.choice = choice
    card.error = undefined
    answered.add(card.requestId)
    bump()

    try {
      if (disposed) throw new Error('The plugin was reloaded: answer on the approval card.')
      if (!route) throw new Error('This chat is not reachable from here right now.')
      if (route.active && !sameRoute(route, activeRoute())) throw new Error('The active connection changed since this card was drawn: answer on the approval card.')

      // Fresh look on the same route, immediately before answering: the very request the card shows must still be pending, with the gateway's exact text.
      const fresh = await request(route, 'approval.pending', { session_id: card.sessionId })
      // review of 9c7bb41 (P2): a reload during that look disposes this store; the new copy has the card now, so this one answers nothing
      if (disposed) throw new Error('The plugin was reloaded: answer on the approval card.')
      const held = previews.get(previewId)
      // ... and a call that names a preview_id must name this card's (review of c141258: a bundle's approval holds each set's text too)
      const still = (Array.isArray(fresh?.approvals) ? fresh.approvals : []).some(r => r?.request_id === card.requestId && held !== undefined && approves(r.command, previewId, held)
        && mayAnswer(r.command, previewId, held))

      if (!still) {
        // gone stale: this card answers nothing more; while the request is still pending the fail-safe panel (Reject only) stands in for it
        answered.delete(card.requestId)
        checked.add(`${card.sessionId}\u0000${card.requestId}`)
        card.gone = true
        card.status = 'failed'
        card.error = 'That approval is no longer waiting (it may have been answered on the approval card).'
        card.settledAt = now()
        bump()

        return
      }

      const result = await request(route, 'approval.respond', { all: false, choice, request_id: card.requestId, session_id: card.sessionId })
      const resolved = result && typeof result === 'object' ? Number(result.resolved) : 0

      card.status = resolved > 0 ? (choice === 'once' ? 'approved' : 'rejected') : 'failed'
      card.error = resolved > 0 ? undefined : 'That approval is no longer waiting (it may have been answered on the approval card).'
      card.settledAt = now()

      if (resolved > 0) {
        done.add(card.requestId)
        pages.forget(card.sessionId, card.requestId)
      } else {
        answered.delete(card.requestId)
        checked.add(`${card.sessionId}\u0000${card.requestId}`)
        card.gone = true
      }
    } catch (error) {
      answered.delete(card.requestId)
      card.status = 'failed'
      card.error = error instanceof Error ? error.message : String(error)
    }

    bump()
  }

  const visible = card => !card.gone && (card.status === 'pending' || card.status === 'sending' || card.status === 'failed' || ((card.status === 'approved' || card.status === 'rejected') && now() - card.settledAt < SETTLE_MS))

  /** A `tool.start` of a chat: the QuickBooks write starting means its approval is about to be asked there, so watch that chat for it. */
  function started(event) {
    const sid = typeof event?.session_id === 'string' && isSessionId(event.session_id) ? event.session_id : null

    if (!sid || disposed || !isQboWrite(event?.payload)) {
      return false
    }

    watch(sid)

    return true
  }

  /** An `approval.request` event of a chat (Desktop 1.0.x fans the canonical prompt event to plugins): a QuickBooks write approval was just asked there,
   *  so look now instead of at the next poll. Any other approval watches nothing. */
  function asked(event) {
    const sid = typeof event?.session_id === 'string' && isSessionId(event.session_id) ? event.session_id : null
    const command = event?.payload?.command

    if (!sid || disposed || typeof command !== 'string' || !WRITE_TOOL_LINE.test(command)) {
      return false
    }

    const rid = event?.payload?.request_id ?? event?.payload?.prompt_id

    if (isRequestId(rid) && !done.has(rid)) {
      const key = `${sid}\u0000${rid}`

      if (!asks.has(key)) asks.set(key, { at: now(), seq: session(sid).started })
      bump()
      later(() => { if (!disposed) bump() }, GRACE_MS + 50) // once the grace is over, "preparing" becomes the fail-safe panel (the native card stays hidden)
    }

    watch(sid)

    return true
  }

  /** The fail-safe panel's Reject: the one answer it can give. Only for a blocked entry, only after the same fresh look respond() does, exact request id. */
  async function rejectUnvouched(sid, rid) {
    const entry = failSafeFor(sid).find(e => e.requestId === rid)

    if (disposed || !entry || entry.phase !== 'blocked' || entry.status === 'sending' || answered.has(rid) || done.has(rid)) {
      return false
    }

    const key = `${sid}\u0000${rid}`
    const route = sessions.get(sid)?.route
    const fail = error => {
      answered.delete(rid)
      rejects.set(key, { error, settledAt: now(), status: 'failed' })
    }

    answered.add(rid)
    rejects.set(key, { error: undefined, settledAt: 0, status: 'sending' })
    bump()

    try {
      if (!route) throw new Error('This chat is not reachable from here right now.')
      if (route.active && !sameRoute(route, activeRoute())) throw new Error('The active connection changed: open this chat again, then reject it.')

      // Fresh look on the same route, immediately before answering: the very request must still be pending, and still a QuickBooks write.
      const fresh = await request(route, 'approval.pending', { session_id: sid })
      const still = (Array.isArray(fresh?.approvals) ? fresh.approvals : []).some(r => r?.request_id === rid && typeof r.command === 'string' && WRITE_TOOL_LINE.test(r.command))

      if (disposed) throw new Error('The plugin was reloaded.')

      if (!still) {
        fail('That approval is no longer waiting. Nothing was changed from here.')
      } else {
        const result = await request(route, 'approval.respond', { all: false, choice: 'deny', request_id: rid, session_id: sid })

        if (result && typeof result === 'object' && Number(result.resolved) > 0) {
          done.add(rid)
          rejects.set(key, { error: undefined, settledAt: now(), status: 'rejected' })
        } else {
          fail('That approval is no longer waiting. Nothing was changed from here.')
        }
      }
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error))
    }

    bump()

    return true
  }

  /** Every QuickBooks write request whose native card stays hidden, as keys (whether or not a card is drawn for it). */
  function live() {
    const sids = new Set([...writes.keys(), ...[...asks.keys()].map(key => key.split('\u0000')[0])])

    return [...sids].flatMap(sid => [...guarded(sid)].map(rid => `${sid}\u0000${rid}`))
  }

  return {
    asked,
    ingest,
    started,
    recover,
    sweep,

    wire: id => previews.get(id)?.wire,

    /** The review files estie_fetch.py reported saving in this chat. With `lookAgain`, a chat with none known here reads its replay once more first (this
     *  window may have missed the event: opened late, reconnected). */
    async fetchedFiles(sid, lookAgain = false) {
      if (lookAgain && !disposed && sid && sessions.get(sid)?.route) {
        await replay(sid)
      }

      return [...(fetched.get(sid) ?? [])]
    },
    fetchedNow: sid => [...(fetched.get(sid) ?? [])],
    previewIds: () => [...previews.keys()],

    /** The previews to draw above this chat's composer: the ones Hermes is asking about, and a just-answered one for a few seconds. */
    cardsFor(sid) {
      return [...cards].filter(([, card]) => card.sessionId === sid && visible(card)).map(([previewId, card]) => ({ previewId, ...card }))
    },

    /** Record the person's choice for a preview that is waiting, and answer it now. Nothing is queued: an approval that is not pending is never answered. */
    decide(previewId, choice, requestId) {
      const card = cards.get(previewId)

      // The click is for the request the card showed when it was drawn: a card that has since moved to another request answers nothing.
      if (disposed || !card || card.gone || done.has(requestId) || card.requestId !== requestId || (choice !== 'once' && choice !== 'deny') || (card.status !== 'pending' && card.status !== 'failed')) {
        return Promise.resolve(false)
      }

      return respond(previewId, choice).then(() => true)
    },

    /** The QuickBooks write approvals pending in this chat whose text is not the text of any preview this chat made (the gateway will refuse them). */
    mismatchesFor: sid => (sid && mismatches.get(sid) ? mismatches.get(sid).split(' ') : []),

    /** Where a preview stands: 'none' before any approval for it has been seen. */
    statusOf(previewId) {
      const card = cards.get(previewId)

      return card ? { error: card.error, kind: card.status } : { kind: 'none' }
    },

    /** The route that answered for this chat (null until one did) - what the card's buttons would use. */
    routeOf: sid => sessions.get(sid)?.route ?? null,

    /** A card for this chat is on screen: look once now (it may have opened late), and keep looking while it has a preview to find. */
    retain(sid) {
      if (!sid) {
        return () => {}
      }

      const s = session(sid)

      s.refs += 1

      if (s.until <= now() && [...previews.values()].some(p => p.session === sid)) {
        s.until = now() + POLL_BUDGET_MS
      }

      ensureTimer()
      void sweep(sid).then(() => lookBack(sid)).catch(() => {})

      let released = false

      return () => {
        if (!released) {
          released = true
          s.refs = Math.max(0, s.refs - 1)

          if (![...sessions.values()].some(wantsPolling)) {
            stopTimer()
          }
        }
      }
    },

    /** A mounted card takes over an approval request of its chat (the feature hides the native card for exactly that request in exactly that chat). Returns the release. */
    claim(sessionId, requestId) {
      if (!isSessionId(sessionId) || !isRequestId(requestId)) {
        return () => {}
      }

      const key = `${sessionId}\u0000${requestId}`

      claims.set(key, (claims.get(key) ?? 0) + 1)
      bump()

      let released = false

      return () => {
        if (!released) {
          released = true
          claims.set(key, (claims.get(key) ?? 1) - 1)

          if ((claims.get(key) ?? 0) <= 0) {
            claims.delete(key)
          }

          bump()
        }
      }
    },

    claimed: () => [...new Set([...claims.keys(), ...live()])].map(key => {
      const [sessionId, requestId] = key.split('\u0000')

      return { requestId, sessionId }
    }),

    /** QuickBooks write requests of this chat whose card is being prepared (not drawn, inside GRACE_MS, first recovery not done): a placeholder, no buttons. */
    preparing: sid => failSafeFor(sid).filter(e => e.phase === 'preparing' && !claims.has(`${sid}\u0000${e.requestId}`)).map(e => e.requestId),

    /**
     * The fail-safe panel's entries for this chat: [{requestId, phase, status, error}]. phase 'preparing' (placeholder, no buttons), 'blocked' (Reject only),
     * 'unreachable' (no route: no button), 'settled' (just rejected). The native card of each stays hidden; nothing here can approve.
     */
    failSafeFor,
    rejectUnvouched,

    /** Where the person was on this card ({item, page}) before a plugin reload, or null (another request or preview: never used). */
    cardPage: (sid, rid, previewId) => pages.get(sid, rid, previewId),
    rememberPage: (sid, rid, previewId, at) => pages.set(sid, rid, previewId, at),

    /**
     * The new incarnation after a hot reload (plugin update): the QuickBooks write requests the old one was hiding stay hidden and inert from the first
     * paint (as if just asked: kept for GRACE_MS and until a pass started after this lists them no more), and their chats are looked at now, so the card
     * is redrawn from approval.pending + the chat's replay without the person or the agent doing anything. Returns the adopted keys.
     */
    adoptReloadGuard() {
      if (disposed) return []

      const keys = takeReloadGuard({ holder, now })

      for (const { sessionId: sid, requestId: rid } of keys) {
        const key = `${sid}\u0000${rid}`

        if (!done.has(rid) && !asks.has(key)) asks.set(key, { at: now(), seq: session(sid).started })
      }

      if (keys.length) {
        bump()
        later(() => { if (!disposed) bump() }, GRACE_MS + 50) // once the grace is over, a request no card vouches for gets the fail-safe panel
        for (const sid of new Set(keys.map(k => k.sessionId))) watch(sid)
      }

      return keys
    },

    /** The plugin was unloaded or reloaded: this store never asks or answers again. What it was hiding is left for a next incarnation (adoptReloadGuard). */
    dispose() {
      if (!disposed) {
        try {
          leaveReloadGuard([...new Set([...claims.keys(), ...live()])].map(key => {
            const [sessionId, requestId] = key.split('\u0000')

            return { requestId, sessionId }
          }), { holder, now })
        } catch {
          // nothing handed over: the next incarnation hides them after its first pass
        }
      }

      disposed = true
      stopTimer()
      listeners.clear()
      claims.clear()
      asks.clear()
      writes.clear()
    },

    subscribe: fn => (listeners.add(fn), () => listeners.delete(fn)),
    snapshot: () => version,
    /** For tests and diagnostics. */
    debug: () => ({ answered: [...answered], done: [...done], cards: [...cards], claims: [...claims.keys()], contested: [...contested], fetched: [...fetched], previews: [...previews.keys()], routes: [...sessions].map(([sid, s]) => [sid, s.route]) })
  }
}
