import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const fixture = name => JSON.parse(readFileSync(join(here, '../fixtures', `${name}.json`), 'utf8'))
/** The text the live native approval card shows for a fixture (the r3 plain card, display filter applied by the server). */
export const nativeCommand = name => JSON.parse(readFileSync(join(here, '../fixtures/native', `${name}.native.json`), 'utf8')).command
/** What the server's approval display filter does to a card: runs of 20+ spaces become a marker. */
export const filtered = text => text.replace(/ {20,}/g, run => `⟨+${run.length} whitespace chars⟩`)

/** The tool.complete event the member runtime REALLY emits for a fixture preview (made by the real tui_gateway code: see make_events.py in the platform repo). */
export const realEvent = name => ({ payload: JSON.parse(readFileSync(join(here, '../fixtures/events', `${name}.tool-complete.json`), 'utf8')), session_id: 's1', type: 'tool.complete' })

export const TOOL = 'mcp__estie__estmere_qbo_api_preview'
export const previewEvent = (id, fx, tool = TOOL) => ({
  payload: { args: {}, name: tool, result: { result: JSON.stringify({ ...fx, preview_id: id }) }, tool_id: `call-${id}` },
  session_id: 's1',
  type: 'tool.complete'
})
export const id = n => String(n).padStart(2, '0').repeat(16).slice(0, 32).replace(/[^0-9a-f]/g, 'a')

/**
 * A fake Hermes gateway (one connection). It holds some chats by runtime session id, each with its own pending approval rows; a session-scoped RPC for a chat
 * it does not hold is refused the way the real gateway refuses it ("session-scoped RPC rejected ... not in memory"), which is what the app's second connection
 * does when it is asked about a chat that lives on the first.
 */
export function fakeConnection(name, chats = {}, { epoch = null, events = {}, noEvents = false, noPending = false } = {}) {
  const calls = []
  const state = { chats: Object.fromEntries(Object.entries(chats).map(([sid, rows]) => [sid, [...rows]])), epoch }
  const request = async (method, params) => {
    calls.push({ method, params })

    const rows = state.chats[params.session_id]

    if (!rows) throw new Error(`session-scoped RPC rejected: method=${method} session_id='${params.session_id}' not in memory`)
    if (method === 'session.events.since') {
      if (noEvents) throw new Error('unknown method session.events.since')
      const all = (events[params.session_id] ?? []).map(e => ({ ...e }))
      const latest = Math.max(0, ...all.map(e => e.seq ?? 0))
      // Hermes v1.0.3 (gateway/session_events.py::since): a cursor without the current replay epoch (or past the latest frame) is answered with
      // snapshot_required and no events; a current one gets the frames after last_seen (frames carry `seq` when the fake's events do).
      if (state.epoch && (params.replay_epoch !== state.epoch || params.last_seen > latest)) return { count: 0, events: [], latest_seq: latest, replay_epoch: state.epoch, snapshot_required: true, truncated: true }

      const after = all.filter(e => e.seq === undefined || e.seq > params.last_seen)

      return { events: after, latest_seq: latest, ...(state.epoch ? { replay_epoch: state.epoch, snapshot_required: false } : {}), truncated: false }
    }

    if (method === 'approval.pending') {
      if (noPending) throw new Error('unknown method approval.pending')

      return { approvals: rows.map(r => ({ ...r })) }
    }

    if (method === 'approval.respond') {
      const hit = rows.findIndex(r => r.request_id === params.request_id)

      if (hit < 0) return { resolved: 0 }
      rows.splice(hit, 1)

      return { resolved: 1 }
    }

    throw new Error(`unexpected ${method}`)
  }

  return { calls, name, request, state }
}

/** Wire connections the way the feature does: the first is the app's ACTIVE gateway, the others are routes from `host.profileRoutes()`. */
export function wire(active, others = []) {
  const routes = others.map((conn, i) => ({ connectionId: conn.name, mode: 'remote', profile: 'default', targetProfile: 'default', _conn: conn, _i: i }))
  const routeCalls = []
  const request = (route, method, params) => {
    if (route && route.active) return active.request(method, params)

    routeCalls.push(route.connectionId)

    return route._conn.request(method, params)
  }

  return { request, routeCalls, routes: async () => routes, routesList: routes }
}
