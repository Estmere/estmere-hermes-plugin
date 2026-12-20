// node proof/capture-events.mjs <ws url> <out.json>   (Node 22+: the global WebSocket)
// One chat on a real member runtime. Approves the PREVIEW if the runtime asks (the proof's fake MCP annotations are not honoured on v1.0.3), then
// records the WRITE approval, the session.events.since replay (without and with replay_epoch) and DENIES the write. Every tool.* payload is kept in full.
import fs from 'node:fs'

const [url, out] = process.argv.slice(2)
const ws = new WebSocket(url)
let id = 0
const waiting = new Map()
const live = []
const send = (method, params) =>
  new Promise((resolve, reject) => {
    id += 1
    waiting.set(id, { reject, resolve })
    ws.send(JSON.stringify({ id, jsonrpc: '2.0', method, params }))
  })
ws.onmessage = ev => {
  const msg = JSON.parse(String(ev.data))
  if (msg.id && waiting.has(msg.id)) {
    const w = waiting.get(msg.id)
    waiting.delete(msg.id)
    msg.error ? w.reject(new Error(JSON.stringify(msg.error))) : w.resolve(msg.result)
  } else if (msg.method === 'event') {
    const t = msg.params.type
    if (t.startsWith('tool.')) { console.log('event', t, msg.params.payload?.name); live.push(msg.params) }
  } else if (msg.method) {
    console.log('server-request', msg.method)
  }
}
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
await send('client.capabilities', { server_requests: true })
const created = await send('session.create', {})
const sid = created.session_id
console.log('session', sid)
await send('prompt.submit', { session_id: sid, text: 'Please apply those payments as we discussed.' })
const answered = new Set()
const result = { sid, live, previewApprovals: [], writeApprovals: [], replayNoEpoch: null, replayWithEpoch: null, respond: null }
for (let i = 0; i < 120; i++) {
  await new Promise(r => setTimeout(r, 500))
  const rows = ((await send('approval.pending', { session_id: sid })).approvals ?? []).filter(r => !answered.has(r.request_id))
  const row = rows[0]
  if (!row) continue
  answered.add(row.request_id)
  if (/Tool: estmere_qbo_api_preview/.test(row.command)) {
    result.previewApprovals.push(row)
    await send('approval.respond', { all: false, choice: 'once', request_id: row.request_id, session_id: sid })
    console.log('approved the preview call')
    continue
  }
  result.writeApprovals.push(row)
  result.replayNoEpoch = await send('session.events.since', { last_seen: 0, session_id: sid })
  result.replayWithEpoch = await send('session.events.since', { last_seen: 0, replay_epoch: result.replayNoEpoch.replay_epoch, session_id: sid })
  result.respond = await send('approval.respond', { all: false, choice: 'deny', request_id: row.request_id, session_id: sid })
  console.log('denied the write')
  await new Promise(r => setTimeout(r, 3000))
  break
}
fs.writeFileSync(out, JSON.stringify(result, null, 1))
console.log('wrote', out, 'live tool events', live.length, 'replay no-epoch', result.replayNoEpoch?.events?.length, 'with-epoch', result.replayWithEpoch?.events?.length)
process.exit(0)
