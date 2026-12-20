// node proof/capture-double.mjs <ws url> <out dir> [scenario ...]   (Node 22+: the global WebSocket)
// One chat per scenario on a real member runtime started with ESTMERE_PROOF_FAKES=double-fakes.py ESTMERE_PROOF_CONFIG=config-double.yaml. Approves the Double
// READS if the runtime asks (the fake's readOnlyHint is not honoured on v1.0.3; on a seat they run with no card), then records the WRITE approval exactly as
// `approval.pending` returns it, the chat's `session.events.since` replay, every live tool.* event, and DENIES the write (nothing is written anywhere).
import fs from 'node:fs'
import path from 'node:path'

const [url, outDir, ...wanted] = process.argv.slice(2)
const scenarios = wanted.length ? wanted : ['update_end_close', 'add_question', 'create_client', 'create_user', 'exclude_bank_feed_transactions', 'update_user', 'delete_bank_feed_rule', 'update_end_close_cold']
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
  } else if (msg.method === 'event' && msg.params.type.startsWith('tool.')) {
    live.push(msg.params)
  }
}
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
await send('client.capabilities', { server_requests: true })
fs.mkdirSync(outDir, { recursive: true })

for (const scenario of scenarios) {
  const { session_id: sid } = await send('session.create', {})
  const mark = live.length
  await send('prompt.submit', { session_id: sid, text: `scenario: ${scenario}` })
  const answered = new Set()
  const result = { scenario, sid, readApprovals: 0, writeApproval: null, replay: null, live: [] }
  for (let i = 0; i < 160 && !result.writeApproval; i++) {
    await new Promise(r => setTimeout(r, 500))
    const rows = ((await send('approval.pending', { session_id: sid })).approvals ?? []).filter(r => !answered.has(r.request_id))
    const row = rows[0]
    if (!row) continue
    answered.add(row.request_id)
    if (/Tool: (get_|list_)/.test(row.command)) {
      result.readApprovals += 1
      await send('approval.respond', { all: false, choice: 'once', request_id: row.request_id, session_id: sid })
      continue
    }
    result.writeApproval = row
    let replay = await send('session.events.since', { last_seen: 0, session_id: sid })
    if (replay?.snapshot_required) replay = await send('session.events.since', { last_seen: 0, replay_epoch: replay.replay_epoch, session_id: sid })
    result.replay = replay
    await send('approval.respond', { all: false, choice: 'deny', request_id: row.request_id, session_id: sid })
  }
  await new Promise(r => setTimeout(r, 2500))
  result.live = live.slice(mark).filter(e => e.session_id === sid || !e.session_id)
  fs.writeFileSync(path.join(outDir, `${scenario}.capture.json`), JSON.stringify(result, null, 1))
  console.log(scenario, 'write approval:', Boolean(result.writeApproval), 'reads approved:', result.readApprovals, 'live tool events:', result.live.length, 'replay events:', result.replay?.events?.length)
}
process.exit(0)
