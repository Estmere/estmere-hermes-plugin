// node proof/double-fixtures.mjs <capture dir> <fixtures dir>
// Turns proof/capture-double.mjs output (a real member runtime, fake Double data) into the test fixtures in tests/fixtures/double/: the write's pending approval
// row as `approval.pending` returned it, the chat's live tool.start / tool.complete events, and its session.events.since replay (tool.complete only).
import fs from 'node:fs'
import path from 'node:path'

const [from, to] = process.argv.slice(2)
fs.mkdirSync(to, { recursive: true })

for (const file of fs.readdirSync(from).filter(f => f.endsWith('.capture.json')).sort()) {
  const cap = JSON.parse(fs.readFileSync(path.join(from, file), 'utf8'))
  const pick = p => ({ args: p.args, is_error: p.is_error, name: p.name, result: p.result })
  const out = {
    approval: { command: cap.writeApproval.command, request_id: cap.writeApproval.request_id },
    live: cap.live.filter(e => e.type === 'tool.start' || e.type === 'tool.complete').map(e => ({ payload: pick(e.payload), session_id: 'chat-1', type: e.type })),
    replay: (cap.replay?.events ?? []).filter(e => e.type === 'tool.complete').map(e => ({ payload: pick(e.payload), type: e.type })),
    scenario: cap.scenario
  }

  fs.writeFileSync(path.join(to, `${cap.scenario}.json`), `${JSON.stringify(out, null, 1)}\n`)
  console.log(cap.scenario, 'live', out.live.length, 'replay', out.replay.length)
}
