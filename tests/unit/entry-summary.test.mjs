// `qbo-change-set/4` layout `entry-summary` (gateway 8f1fe6d34, Dec 22): a bill, invoice, credit memo, ... with more lines than a card draws is an AMOUNT
// SUMMARY by account, item or category; and the review PDF / CSV buttons on every summarized card (0.1.19). The fixtures are real preview results made by
// estie-connector-gateway's own code (tests/fixtures/entry-summary/make_fixtures.py), with their review_files metadata and the real review CSV of one.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { agreesWithText, ENTRY_SUMMARY_LAYOUT, isApprovalFor, parseChangeSetCard, previewFromEvent, UNIFORM_SCHEMA } from '../../src/features/qbo-change-sets/model.js'
import { fetchedFilesIn, NOTES, openReviewFile, reviewFilesOf, reviewFor, reviewIo, sha256Hex } from '../../src/features/qbo-change-sets/review-files.js'
import { createStore } from '../../src/features/qbo-change-sets/store.js'
import { fixture, previewEvent } from './helpers.mjs'

const VALID = ['es-bill-create', 'es-bill-exact', 'es-invoice-create', 'es-invoice-update', 'es-invoice-delete', 'es-invoice-void', 'es-invoice-subtotal', 'es-rollover-130', 'es-mixed-3']
const fx = name => fixture(`entry-summary/${name}`)
const wireOf = (f, patch = {}) => ({ fingerprint: f.fingerprint, ledger: f.ledger_change_set, schema: f.ledger_change_set.schema, text: f.change_set, ...patch })
const copy = value => JSON.parse(JSON.stringify(value))

const here = dirname(fileURLToPath(import.meta.url))
const src = join(here, '../../src/features/qbo-change-sets')
const CSV = readFileSync(join(here, '../fixtures/entry-summary/es-bill-create.csv'))
const shim = `export const createElement = (type, props, ...children) => ({ type, props: { ...(props || {}), children: children.flat(Infinity) } })
export const useState = init => { const i = globalThis.__n = (globalThis.__n ?? 0) + 1; const v = globalThis.__state?.[i - 1]; return [v !== undefined ? v : typeof init === 'function' ? init() : init, () => {}] }
export const useEffect = () => {}
export const useSyncExternalStore = (_s, snap) => snap()`
const asUrl = text => `data:text/javascript;base64,${Buffer.from(text).toString('base64')}`
const ui = await import(asUrl(`${readFileSync(join(src, 'ui.js'), 'utf8')
  .replace("from 'react'", `from '${asUrl(shim)}'`)
  .replace("from './model.js'", `from '${pathToFileURL(join(src, 'model.js')).href}'`)}\nexport { ChangeSetView as __view }`))

function walk(node, out = { nodes: [], text: [] }) {
  if (node === null || node === undefined || node === false || node === true) return out
  if (Array.isArray(node)) { node.forEach(n => walk(n, out)); return out }
  if (typeof node !== 'object') { out.text.push(String(node)); return out }
  if (typeof node.type === 'function') return walk(node.type(node.props), out)
  out.nodes.push(node)
  walk(node.props.children, out)
  return out
}
const view = (f, state = [0, false], review = null) => {
  globalThis.__state = [undefined, ...state]
  globalThis.__n = 0
  const set = parseChangeSetCard(wireOf(f))
  const store = { subscribe: () => () => {}, snapshot: () => 0, statusOf: () => ({ kind: 'pending' }), cardsFor: () => [{ previewId: f.preview_id, requestId: 'r1' }], routeOf: () => 'c', claim: () => () => {}, decide: async () => true }
  const tree = walk(ui.__view({ previewId: f.preview_id, review, sessionId: 's1', set, store }))
  globalThis.__state = undefined
  return { set, text: tree.text.join(' '), tree }
}
const attr = (tree, name) => tree.nodes.filter(n => n.props[name] !== undefined)
const refused = (label, wire) => {
  const set = parseChangeSetCard(wire)

  assert.ok(set === null || ui.assess(set).ok === false, `${label}: must not be drawn`)
}
const text = (name, from, to) => {
  const f = fx(name)

  assert.ok(f.change_set.includes(from), `${name}: ${from}`)
  return wireOf(f, { text: f.change_set.replace(from, to) })
}
const payload = (name, edit) => {
  const f = fx(name)
  const ledger = copy(f.ledger_change_set)

  edit(ledger)
  return wireOf(f, { ledger })
}

describe('entry-summary (qbo-change-set/4): every real gateway shape is drawn, held to its text', () => {
  it('parses all nine real previews: no problems, every item agrees with the text, assess() lets it take over', () => {
    for (const name of VALID) {
      const f = fx(name)
      const set = parseChangeSetCard(wireOf(f))

      assert.equal(f.ledger_change_set.schema, UNIFORM_SCHEMA, name)
      assert.equal(f.ledger_change_set.layout, ENTRY_SUMMARY_LAYOUT, name)
      assert.ok(set, `${name}: parsed`)
      assert.equal(set.kind, 'journal', name)
      assert.deepEqual(set.problems, [], name)
      assert.equal(set.fingerprint, f.fingerprint, name)
      assert.ok(set.items.every(item => agreesWithText(item).agrees), name)
      assert.deepEqual(ui.assess(set), { ok: true, reasons: [] }, name)
      const got = previewFromEvent(previewEvent(f.preview_id, f))

      assert.equal(got.previewId, f.preview_id, name)
      assert.deepEqual(got.wire.reviewFiles, f.review_files, `${name}: the review files ride with the preview`)
      assert.ok(isApprovalFor(`Server: estie    Tool: estmere_qbo_api_write\n${f.change_set}`, f.change_set), name)
    }
  })

  it('a 100-line bill: one amount table by account, the sum, memos line, WHAT THIS SETS', () => {
    const item = parseChangeSetCard(wireOf(fx('es-bill-create'))).items[0]
    const [s] = item.summaries

    assert.equal(item.entrySummary, true)
    assert.equal(item.layout, 'summary')
    assert.equal(item.balanced, null, 'a bill has no debit/credit balance')
    assert.equal(s.name, 'SUMMARY BY ACCOUNT / ITEM / CATEGORY')
    assert.deepEqual(s.groups, [{ group: '6000 Job Costs:Job Cost 1000 (id 1000)', lines: 50, amount: '62.50' }, { group: '6001 Job Costs:Job Cost 1001 (id 1001)', lines: 50, amount: '62.50' }])
    assert.deepEqual(s.total, { lines: 100, amount: '125.00' })
    assert.deepEqual(item.sets, [['TxnDate', '2026-10-05'], ['VendorRef', 'Shipper Inc']])
    assert.match(item.meta, /^Line memos: on 100 lines/)
  })

  it('an invoice update: AFTER and BEFORE tables, the Lines row, the recorded total and the REMOVES warning; delete and void: the entry as it is now', () => {
    const up = parseChangeSetCard(wireOf(fx('es-invoice-update'))).items[0]

    assert.deepEqual(up.summaries.map(s => [s.name, s.total.lines, s.total.amount]), [['SUMMARY BY ACCOUNT / ITEM / CATEGORY \u2014 AFTER THIS CHANGE', 98, '349.60'], ['SUMMARY BY ACCOUNT / ITEM / CATEGORY \u2014 BEFORE THIS CHANGE', 100, '415.00']])
    assert.equal(up.linesNote, '50 of 98 lines change (0 new, 50 edited), 2 removed, 48 unchanged. The tables below summarize the whole entry by account, item or category.')
    assert.equal(up.totalBefore, '120.00')
    assert.match(up.warnings[0], /^This update REMOVES 2 lines/)
    for (const [name, op] of [['es-invoice-delete', 'delete'], ['es-invoice-void', 'void']]) {
      const set = parseChangeSetCard(wireOf(fx(name)))

      assert.equal(set.destructive, 1, name)
      assert.equal(set.items[0].operation, op)
      assert.equal(set.items[0].summaries[0].name, 'SUMMARY BY ACCOUNT / ITEM / CATEGORY \u2014 THE ENTRY AS IT IS NOW')
      assert.deepEqual(set.items[0].facts.map(([k]) => k), ['Balance', 'CustomerRef', 'DocNumber', 'TotalAmt', 'TxnDate'])
    }
  })

  it('over 120 groups: the rollover row, and the groups plus the rollover tie to the sum; subtotal lines counted in the title only; line-level exact fields', () => {
    const [s] = parseChangeSetCard(wireOf(fx('es-rollover-130'))).items[0].summaries

    assert.equal(s.groups.length, 120)
    assert.deepEqual(s.other, { count: 10, lines: 10, amount: '12.50' })
    assert.deepEqual(s.total, { lines: 130, amount: '162.50' })
    const [sub] = parseChangeSetCard(wireOf(fx('es-invoice-subtotal'))).items[0].summaries

    assert.equal(sub.lineCount, 46)
    assert.equal(sub.subtotalLines, 1)
    assert.deepEqual(sub.total, { lines: 45, amount: '183.00' })
    assert.deepEqual(parseChangeSetCard(wireOf(fx('es-bill-exact'))).items[0].exactLines, ['AccountBasedExpenseLineDetail.BillableStatus on 60 lines'])
  })

  it('a mixed set: a large bill (entry summary), a large journal entry (journal summary) and a small bill drawn as its exact text', () => {
    const set = parseChangeSetCard(wireOf(fx('es-mixed-3')))

    assert.deepEqual(set.items.map(i => [i.layout, i.entrySummary, i.entity]), [['summary', true, 'Bill'], ['summary', false, 'JournalEntry'], ['full', false, 'Bill']])
    assert.equal(set.items[1].balanced, true)
    assert.deepEqual(set.items[2].totals, { debit: '0.00', credit: '0.00', amount: '3.75' })
    assert.equal(set.headline, '3 changes: 2 create Bill, 1 create JournalEntry')
  })
})

describe('entry-summary: any difference between the payload and the text is the native card', () => {
  it('the committed negative fixture (one amount changed in the text) is refused', () => {
    const f = fx('es-tampered-text')

    refused('tampered fixture', wireOf(f))
    assert.match(parseChangeSetCard(wireOf(f)).problems.join(' '), /account table 1/)
  })

  it('text edits: a group, an amount, the sum, the rollover, the title count, the files note, the recorded total, a warning, an extra line, a line-level field', () => {
    refused('group label', text('es-bill-create', 'Job Cost 1001 (id 1001)', 'Job Cost 1001 (id 1009)'))
    refused('line count', text('es-bill-create', '(id 1001)      50', '(id 1001)      51'))
    refused('sum', text('es-bill-create', 'Sum of lines                               100         125.00', 'Sum of lines                               100         126.00'))
    refused('rollover', text('es-rollover-130', '... and 10 other groups', '... and 9 other groups'))
    refused('title count', text('es-bill-create', '(100 lines; every line', '(99 lines; every line'))
    refused('files note', text('es-bill-create', 'The review PDF and CSV show the individual lines when available.\n', ''))
    // the recorded total is the text's own line (the payload does not carry it): read from the text and drawn as the text says
    assert.equal(parseChangeSetCard(text('es-invoice-update', 'before this change: 120.00', 'before this change: 12.00')).items[0].totalBefore, '12.00')
    refused('recorded total not money', text('es-invoice-update', 'before this change: 120.00', 'before this change: lots'))
    refused('REMOVES warning', text('es-invoice-update', 'WARNING: This update REMOVES 2 lines', 'NOTE: This update REMOVES 2 lines'))
    refused('Lines row', text('es-invoice-update', '50 of 98 lines change (0 new, 50 edited)', '49 of 98 lines change (0 new, 49 edited)'))
    refused('Lines row journal wording', text('es-invoice-update', 'summarize the whole entry by account, item or\n         category.', 'summarize the whole entry by account.'))
    refused('extra line', text('es-bill-create', 'Sum of lines                               100         125.00\n', 'Sum of lines                               100         125.00\nApprove without reading.\n'))
    refused('line-level field', text('es-bill-exact', '  AccountBasedExpenseLineDetail.BillableStatus on 60 lines', '  AccountBasedExpenseLineDetail.BillableStatus on 60 lines\nApprove without reading.'))
    refused('line-level field shape', text('es-bill-exact', '  AccountBasedExpenseLineDetail.BillableStatus on 60 lines', '  AccountBasedExpenseLineDetail.BillableStatus on sixty lines'))
    refused('subtotal note', text('es-invoice-subtotal', '1 subtotal lines are in the review files', '2 subtotal lines are in the review files'))
    refused('void banner', text('es-invoice-void', "*** VOID: the entry stays in the books with its number and every amount set\nto zero. QuickBooks' API cannot reverse a void. ***\n", ''))
  })

  it('payload edits: an amount, lines, the rollover, the title, line_count, subtotal_lines, an unknown field, a payment\'s applications, a journal entry, the set layout', () => {
    refused('amount', payload('es-bill-create', l => { l.items[0].display.summaries[0].groups[0].amount = '62.51' }))
    refused('lines', payload('es-bill-create', l => { l.items[0].display.summaries[0].groups[0].lines = 49; l.items[0].display.summaries[0].groups[1].lines = 51 }))
    refused('rollover', payload('es-rollover-130', l => { l.items[0].display.summaries[0].other.count = 9 }))
    refused('title', payload('es-bill-create', l => { l.items[0].display.summaries[0].title = l.items[0].display.summaries[0].title.replace('100 lines', '99 lines') }))
    refused('line_count', payload('es-bill-create', l => { l.items[0].display.line_count = 99 }))
    refused('subtotal_lines', payload('es-invoice-subtotal', l => { l.items[0].display.summaries[0].subtotal_lines = 2 }))
    refused('line_count with the subtotal on a create (review of 0.1.19)', payload('es-invoice-subtotal', l => { l.items[0].display.line_count = 46 }))
    refused('unknown group field', payload('es-bill-create', l => { l.items[0].display.summaries[0].groups[0].note = 'x' }))
    refused('payment applications', payload('es-bill-create', l => { l.items[0].display.summaries[0].amount_kind = 'unsigned-applications' }))
    refused('a payment is never summarized', payload('es-bill-create', l => { l.items[0].txn_type = 'Payment' }))
    refused('a journal entry is a journal summary', payload('es-bill-create', l => { l.items[0].txn_type = 'JournalEntry' }))
    refused('swapped tables', payload('es-invoice-update', l => { l.items[0].display.summaries.reverse() }))
    assert.equal(parseChangeSetCard(payload('es-bill-create', l => { l.layout = 'journal-summary' })), null, 'a set with an entry summary says entry-summary')
    assert.equal(parseChangeSetCard(payload('es-mixed-3', l => { l.layout = 'journal-summary' })), null, 'entry-summary wins in a mixed set')
    assert.equal(parseChangeSetCard(payload('es-bill-create', l => { l.items[0].layout = 'entry-summary-v2' })), null, 'unknown item layout')
  })
})

describe('entry-summary: the card', () => {
  it('a single bill: Create Bill chip, no balance pill, the amount table with its Sum row, the files note', () => {
    const { text: drawn, tree } = view(fx('es-bill-create'))

    assert.match(drawn, /Create Bill/)
    assert.doesNotMatch(drawn, /Balanced/)
    assert.deepEqual(attr(tree, 'data-entry-table').map(n => n.props['data-entry-table']), ['SUMMARY BY ACCOUNT / ITEM / CATEGORY'])
    assert.equal(attr(tree, 'data-entry-row').length, 3, '2 groups + Sum of lines')
    assert.match(drawn, /Sum of lines 100 125\.00/)
    assert.match(drawn, /The review PDF and CSV show the individual lines\./)
    assert.doesNotMatch(drawn, /QUICKBOOKS CHANGE SET/)
  })

  it('an update: AFTER and BEFORE tables, no recorded total; a delete asks once more; the rollover row; a subtotal note; a mixed set pages', () => {
    const up = view(fx('es-invoice-update'))

    assert.equal(attr(up.tree, 'data-entry-table').length, 2)
    assert.match(up.text, /After this change/)
    assert.match(up.text, /Before this change/)
    assert.doesNotMatch(up.text, /recorded total/i) // RJ, Dec 26: QuickBooks recomputes it; not drawn (it stays in the gateway's text)
    assert.match(view(fx('es-invoice-delete'), [0, true]).text, /Approve this delete\? This cannot be undone from here\./)
    assert.match(view(fx('es-invoice-void'), [0, true]).text, /Approve this void\?/)
    assert.match(view(fx('es-rollover-130')).text, /… and 10 other groups 10 12\.50/)
    assert.match(view(fx('es-invoice-subtotal')).text, /1 subtotal line is in the review files/)
    const journal = view(fx('es-mixed-3'), [1, false])

    assert.match(journal.text, /2 of 3/)
    assert.equal(attr(journal.tree, 'data-journal-table').length, 1)
    assert.match(view(fx('es-mixed-3'), [2, false]).text, /THE ENTRY TO BE POSTED/)
  })
})

// -- the review PDF / CSV buttons ------------------------------------------------------------------------------------------------
const fetchEvent = (sid, ...files) => ({
  payload: { name: 'terminal', result: JSON.stringify({ exit_code: 0, output: files.map(f => JSON.stringify({ outcome: 'success', ...f })).join('\n') }), tool_id: 't1' },
  session_id: sid,
  type: 'tool.complete'
})
const dataUrlOf = (bytes, mime = 'text/csv') => `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`

describe('review files (0.1.19): what the gateway staged, what the agent saved, and the SHA-256 check before anything opens', () => {
  it('reads review_files bound to the set fingerprint; a file named for another set is not used', () => {
    const f = fx('es-bill-create')
    const files = reviewFilesOf(f.review_files, f.fingerprint)

    assert.equal(files.csv.sha256, createHash('sha256').update(CSV).digest('hex'), 'the committed review CSV is the one the gateway fingerprinted')
    assert.equal(files.csv.size, CSV.length)
    assert.equal(files.pdf.name, `qbo-preview-${f.fingerprint}.pdf`)
    assert.equal(files.pdf.pages, 4)
    assert.equal(files.expiresIn, 1800)
    assert.equal(reviewFilesOf(f.review_files, 'aaaaaaaaaaaa'), null)
    assert.equal(reviewFilesOf({ ...f.review_files, csv: { ...f.review_files.csv, sha256: 'x' } }, f.fingerprint).csv, null)
    assert.deepEqual(reviewFilesOf({ pdf: { message: 'no PyMuPDF', unavailable: 'review_files_not_built' } }, f.fingerprint).pdf, { message: 'no PyMuPDF', unavailable: 'review_files_not_built' })
    assert.ok(reviewFilesOf(fx('es-journal-500').review_files, fx('es-journal-500').fingerprint).pdf, 'a journal summary carries them too')
  })

  it('reads estie_fetch.py\'s own success lines from a terminal tool.complete, and nothing else', () => {
    const line = { name: 'qbo-preview-eaa82a040d74.csv', path: '/opt/data/workspace/fetched/qbo-preview-eaa82a040d74.csv', sha256: 'a'.repeat(64), size: 10 }

    assert.deepEqual(fetchedFilesIn(fetchEvent('s1', line).payload), [line])
    assert.deepEqual(fetchedFilesIn({ name: 'terminal', result: { output: `saving...\n${JSON.stringify({ outcome: 'success', ...line })}\n` } }), [line])
    assert.deepEqual(fetchedFilesIn({ name: 'terminal', result: JSON.stringify({ output: JSON.stringify({ outcome: 'refused', ...line }) }) }), [])
    assert.deepEqual(fetchedFilesIn({ name: 'terminal', result: JSON.stringify({ output: JSON.stringify({ outcome: 'success', ...line, path: 'fetched/x.csv' }) }) }), [], 'a relative path')
  })

  it('a matching CSV is saved and a matching PDF opens in the preview pane with exactly the checked bytes', async () => {
    const f = fx('es-bill-create')
    const files = reviewFilesOf(f.review_files, f.fingerprint)
    const saved = [{ name: files.csv.name, path: '/w/fetched/x.csv', sha256: files.csv.sha256, size: files.csv.size }]
    const calls = []
    const io = { read: async path => (calls.push(['read', path]), dataUrlOf(CSV, 'application/octet-stream')), saveCsv: async a => (calls.push(['save', Buffer.from(a.bytes).equals(CSV), a.name]), true), openPdf: async () => assert.fail('not a pdf') }
    const done = await openReviewFile({ file: files.csv, io, kind: 'csv', saved: async () => saved })

    assert.deepEqual(done, { note: `Saved ${files.csv.name} (SHA-256 checked).`, ok: true })
    assert.deepEqual(calls, [['read', '/w/fetched/x.csv'], ['save', true, files.csv.name]], 'the checked bytes are saved, not the path')
    const pdfBytes = Buffer.from('%PDF-1.7 test')
    const pdf = { ...files.pdf, sha256: await sha256Hex(pdfBytes), size: pdfBytes.length }
    let opened = null
    const pio = { openPdf: async a => ((opened = a), true), read: async () => dataUrlOf(pdfBytes, 'application/octet-stream'), saveCsv: async () => assert.fail('not a csv') }
    const shown = await openReviewFile({ file: pdf, io: pio, kind: 'pdf', saved: async () => [{ name: pdf.name, path: '/w/fetched/p.pdf', sha256: pdf.sha256, size: pdf.size }] })

    assert.equal(shown.ok, true)
    assert.equal(opened.dataUrl, dataUrlOf(pdfBytes, 'application/pdf'))
    assert.ok(Buffer.from(opened.bytes).equals(pdfBytes))
    assert.equal(opened.path, undefined, 'no workspace path that a reload could read again')
  })

  it('not fetched by the agent: a click fetches it through the seat route, then the same SHA-256 check opens it (RJ, Dec 26)', async () => {
    const f = fx('es-bill-create')
    const files = reviewFilesOf(f.review_files, f.fingerprint)
    const calls = []
    const io = {
      fetch: async file => (calls.push(['fetch', file.fetchId, file.name]), { outcome: 'success', path: '/w/fetched/new.csv', name: file.name, size: file.size, sha256: file.sha256 }),
      read: async path => (calls.push(['read', path]), dataUrlOf(CSV, 'application/octet-stream')),
      saveCsv: async a => (calls.push(['save', Buffer.from(a.bytes).equals(CSV)]), true),
      openPdf: async () => assert.fail('not a pdf')
    }
    const done = await openReviewFile({ file: files.csv, io, kind: 'csv', saved: async () => [] })

    assert.equal(done.ok, true, JSON.stringify(done))
    assert.deepEqual(calls, [['fetch', files.csv.fetchId, files.csv.name], ['read', '/w/fetched/new.csv'], ['save', true]])
    // what the route saved is still hashed: bytes that are not the preview's are never opened
    const tampered = { ...io, read: async () => dataUrlOf(Buffer.concat([CSV, Buffer.from('x')])), saveCsv: async () => assert.fail('saved') }
    assert.deepEqual(await openReviewFile({ file: files.csv, io: tampered, kind: 'csv', saved: async () => [] }), { note: NOTES.mismatch('csv'), ok: false })
    // the route refused, or the seat has no route yet (older template): say so, open nothing
    const refused = { ...io, fetch: async () => ({ outcome: 'connector_unavailable', message: 'The file did not arrive.' }) }
    assert.deepEqual(await openReviewFile({ file: files.csv, io: refused, kind: 'csv', saved: async () => [] }), { note: NOTES.fetchFailed('csv', 'The file did not arrive.'), ok: false })
    const noRoute = { ...io, fetch: async () => { throw new Error('404 Not Found') } }
    assert.deepEqual(await openReviewFile({ file: files.csv, io: noRoute, kind: 'csv', saved: async () => [] }), { note: NOTES.fetchFailed('csv', '404 Not Found'), ok: false })
    // a route answer naming another file is not used
    const other = { ...io, fetch: async file => ({ outcome: 'success', path: '/w/fetched/x.csv', name: file.name, size: 1, sha256: 'b'.repeat(64) }) }
    assert.deepEqual(await openReviewFile({ file: files.csv, io: other, kind: 'csv', saved: async () => [] }), { note: NOTES.missing('csv'), ok: false })
  })

  it('refuses a file whose bytes are not the preview\'s, a saved file with another SHA-256, and says what to do when nothing was fetched', async () => {
    const f = fx('es-bill-create')
    const files = reviewFilesOf(f.review_files, f.fingerprint)
    const never = { openPdf: async () => assert.fail('opened'), read: async () => dataUrlOf(Buffer.concat([CSV, Buffer.from('x')])), saveCsv: async () => assert.fail('saved') }
    const good = [{ name: files.csv.name, path: '/w/fetched/x.csv', sha256: files.csv.sha256, size: files.csv.size }]

    assert.deepEqual(await openReviewFile({ file: files.csv, io: never, kind: 'csv', saved: async () => good }), { note: NOTES.mismatch('csv'), ok: false }, 'changed on disk since it was fetched')
    assert.deepEqual(await openReviewFile({ file: files.csv, io: never, kind: 'csv', saved: async () => [{ ...good[0], sha256: 'b'.repeat(64) }] }), { note: NOTES.mismatch('csv'), ok: false }, 'another file of that name')
    assert.deepEqual(await openReviewFile({ file: files.pdf, io: never, kind: 'pdf', saved: async () => [] }), { note: NOTES.missing('pdf'), ok: false })
    assert.match(NOTES.missing('pdf'), /Ask the agent to fetch the review PDF first/)
    assert.match(NOTES.mismatch('csv'), /does not match this preview's fingerprint/)
    assert.deepEqual(await openReviewFile({ file: { message: 'not built', unavailable: 'x' }, io: never, kind: 'pdf', saved: async () => [] }), { note: 'not built', ok: false })
    assert.deepEqual(await openReviewFile({ file: files.csv, io: { ...never, read: async () => { throw new Error('404') } }, kind: 'csv', saved: async () => good }), { note: NOTES.readFailed('csv'), ok: false })
  })

  it('reviewIo: reads through Desktop\'s own file route on the chat\'s connection; opens the PDF as an in-memory snapshot; saves the checked bytes', async () => {
    const calls = []
    const desk = { api: async req => (calls.push(['api', req]), { dataUrl: 'data:application/pdf;base64,AAAA' }) }
    const clicks = []
    const doc = { body: { appendChild: a => clicks.push(a) }, createElement: () => ({ click() { this.clicked = true }, remove() {}, style: {} }) }
    const previews = []
    const store = { routeOf: () => ({ active: true, connectionId: 'conn-1' }) }
    const io = reviewIo(store, { openPreview: t => previews.push(t) }, 's1', desk, doc)

    assert.equal(await io.read('/opt/data/w/fetched/a b.pdf'), 'data:application/pdf;base64,AAAA')
    assert.deepEqual(calls[0], ['api', { connectionId: 'conn-1', path: '/api/fs/read-data-url?path=%2Fopt%2Fdata%2Fw%2Ffetched%2Fa%20b.pdf' }])
    const retry = reviewIo({ routeOf: () => ({ connectionId: 'c2', profile: 'lead' }) }, {}, 's9', { api: async req => { calls.push(['api', req]); if (!req.path.includes('session_id')) throw new Error('404'); return 'data:x;base64,AA==' } }, doc)

    assert.equal(await retry.read('/workspace/fetched/p.pdf'), 'data:x;base64,AA==')
    assert.deepEqual(calls.slice(-2).map(([, r]) => r), [{ connectionId: 'c2', path: '/api/fs/read-data-url?path=%2Fworkspace%2Ffetched%2Fp.pdf', profile: 'lead' }, { connectionId: 'c2', path: '/api/fs/read-data-url?path=%2Fworkspace%2Ffetched%2Fp.pdf&session_id=s9', profile: 'lead' }], 'a sandboxed path is read again with its session')
    const bytes = new Uint8Array([37, 80, 68, 70])

    assert.equal(await io.openPdf({ bytes, dataUrl: 'data:application/pdf;base64,JVBERg==', name: 'p.pdf', size: 4 }), true)
    assert.equal(previews.length, 1)
    assert.match(previews[0].url, /^blob:/)
    assert.deepEqual({ ...previews[0], url: 'blob' }, { byteSize: 4, dataUrl: 'data:application/pdf;base64,JVBERg==', kind: 'file', label: 'p.pdf', mimeType: 'application/pdf', previewKind: 'pdf', source: 'p.pdf', transient: true, url: 'blob' })
    assert.equal(await io.saveCsv({ bytes: new Uint8Array([97]), name: 'c.csv' }), true)
    assert.equal(clicks.at(-1).download, 'c.csv')
    assert.match(clicks.at(-1).href, /^blob:/)
    assert.equal(clicks.at(-1).clicked, true)
    assert.equal(await retry.openPdf({ bytes, dataUrl: '', name: 'p.pdf', size: 4 }), true, 'no openPreview (Desktop v0.23.4): the checked PDF is saved instead')
    assert.equal(clicks.at(-1).download, 'p.pdf')
    assert.equal(reviewIo({ routeOf: () => null }, {}, 's1', desk, doc), null, 'a chat with no route')
    assert.equal(reviewIo(store, {}, 's1', {}, doc), null, 'no Desktop bridge')
  })

  it('the store keeps estie_fetch.py\'s saves per chat, live or from the chat\'s replay; reviewFor ties them to the card', async () => {
    const f = fx('es-bill-create')
    const files = f.review_files
    const save = { name: files.csv.name, path: '/w/fetched/x.csv', sha256: files.csv.sha256, size: files.csv.size }
    const replay = { events: [{ payload: fetchEvent('s1', save).payload, type: 'tool.complete' }] }
    const store = createStore({ request: async (_r, method) => (method === 'session.events.since' ? replay : { approvals: [] }), setTimer: () => 1, clearTimer: () => {} })

    store.ingest(previewEvent(f.preview_id, f))
    assert.deepEqual(store.fetchedNow('s1'), [])
    await store.sweep('s1')
    assert.deepEqual(await store.fetchedFiles('s1', true), [save], 'looked for in the replay when a click finds nothing')
    assert.deepEqual(store.fetchedNow('s2'), [], 'never another chat\'s')
    store.ingest(fetchEvent('s3', save))
    assert.deepEqual(store.fetchedNow('s3'), [save], 'a live event')

    const set = parseChangeSetCard(store.wire(f.preview_id))
    const saved = []
    const review = reviewFor(store, () => ({ openPdf: async () => true, read: async path => (saved.push(path), dataUrlOf(CSV)), saveCsv: async a => (saved.push(a.name), true) }), 's1', f.preview_id, set)

    assert.equal(review.files.csv.sha256, files.csv.sha256)
    assert.deepEqual(await review.open('csv'), { note: `Saved ${files.csv.name} (SHA-256 checked).`, ok: true })
    assert.deepEqual(saved, ['/w/fetched/x.csv', files.csv.name])
    assert.equal(reviewFor(store, () => null, 's1', 'nope', null), null)
    store.dispose()
  })

  it('the card: the action bar beside the fingerprint, sizes on the buttons, and a note while the files are not fetched yet', () => {
    const f = fx('es-bill-create')
    const files = reviewFilesOf(f.review_files, f.fingerprint)
    const waiting = view(f, [0, false, undefined], { files, open: async () => ({ note: '', ok: true }), saved: [] })
    const bar = attr(waiting.tree, 'data-review-files')[0]

    assert.equal(bar.props['data-review-files'], f.fingerprint)
    assert.equal(attr(waiting.tree, 'data-review-fingerprint')[0].props['data-review-fingerprint'], f.fingerprint)
    assert.match(waiting.text, /Preview PDF \(112 KB · 4 pages\)/)
    assert.match(waiting.text, /Download full CSV \(25 KB\)/)
    assert.match(waiting.text, /a click fetches the review PDF and CSV and checks it first/)
    assert.deepEqual(attr(waiting.tree, 'data-review-status').map(n => n.props['data-review-status']), ['missing', 'missing'])
    const ready = view(f, [0, false, undefined], { files, open: async () => ({ note: '', ok: true }), saved: [{ name: files.csv.name, path: '/w/x.csv', sha256: files.csv.sha256, size: 1 }, { name: files.pdf.name, path: '/w/x.pdf', sha256: 'c'.repeat(64), size: 1 }] })

    assert.deepEqual(attr(ready.tree, 'data-review-status').map(n => n.props['data-review-status']), ['mismatch', 'ready'])
    assert.equal(attr(view(f).tree, 'data-review-files').length, 0, 'no review files: no bar')
    const refusedNote = view(f, [0, false, { busy: '', note: NOTES.mismatch('pdf'), ok: false }], { files, open: async () => ({}), saved: [] })

    assert.equal(attr(refusedNote.tree, 'data-review-note')[0].props['data-review-note'], 'refused')
    assert.match(refusedNote.text, /does not match this preview's fingerprint/)
    assert.equal(attr(refusedNote.tree, 'data-change-set-actions').length, 1, 'the approval buttons are still there')
  })
})
