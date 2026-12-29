// `qbo-change-set/4`, Dec 24 (gateway branch estmere/qbo-bundles, SCHEMA-batch.md): `record-rows` and `entry-rows` (rows only in the text), `apply-ar` sent with
// `items: []`, and `bundle` (several sets under one approval, one page per set). Fixtures: real previews made by the gateway's own code
// (tests/fixtures/rows-bundles/make_fixtures.py). Each card is drawn only when it is read from its text line for line, adds up, and agrees with the payload and
// the result's own fingerprints; any difference is the native card (assess() says no).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { agreesWithText, parseChangeSetCard, previewFromEvent } from '../../src/features/qbo-change-sets/model.js'
import { fixture, previewEvent } from './helpers.mjs'
import { reviewFilesOf } from '../../src/features/qbo-change-sets/review-files.js'

const here = dirname(fileURLToPath(import.meta.url))
const src = join(here, '../../src/features/qbo-change-sets')
const shim = `export const createElement = (type, props, ...children) => ({ type, props: { ...(props || {}), children: children.flat(Infinity) } })
export const useState = init => [typeof init === 'function' ? init() : init, () => {}]
export const useEffect = () => {}
export const useSyncExternalStore = (_s, snap) => snap()`
const asUrl = text => `data:text/javascript;base64,${Buffer.from(text).toString('base64')}`
const ui = await import(asUrl(`${readFileSync(join(src, 'ui.js'), 'utf8')
  .replace("from 'react'", `from '${asUrl(shim)}'`)
  .replace("from './model.js'", `from '${pathToFileURL(join(src, 'model.js')).href}'`)}\nexport { ChangeSetView as __view, BundleBody as __bundle }`))

function walk(node, out = { nodes: [], text: [] }) {
  if (node === null || node === undefined || node === false || node === true) return out
  if (Array.isArray(node)) { node.forEach(n => walk(n, out)); return out }
  if (typeof node !== 'object') { out.text.push(String(node)); return out }
  if (typeof node.type === 'function') return walk(node.type(node.props), out)
  out.nodes.push(node)
  walk(node.props.children, out)
  return out
}
const fx = name => fixture(`rows-bundles/${name}`)
const wireOf = (f, patch = {}) => ({ fingerprint: f.fingerprint, ledger: f.ledger_change_set, schema: f.ledger_change_set.schema, text: f.change_set, resultItems: f.items, sets: f.sets, ...patch })
const copy = value => JSON.parse(JSON.stringify(value))
const store = f => ({ subscribe: () => () => {}, snapshot: () => 0, statusOf: () => ({ kind: 'pending' }), cardsFor: () => [{ previewId: f.preview_id, requestId: 'r1' }], routeOf: () => 'c', claim: () => () => {}, decide: async () => true })
const view = (f, wire = wireOf(f)) => {
  const set = parseChangeSetCard(wire)
  return { set, tree: walk(ui.__view({ previewId: f.preview_id, sessionId: 's1', set, store: store(f) })) }
}
const attr = (tree, name, value) => tree.nodes.filter(n => n.props[name] !== undefined && (value === undefined || n.props[name] === value))
const drawn = set => set !== null && ui.assess(set).ok
/** Replace the first occurrence of `from` in the text with `to` (same length keeps the columns). */
const edited = (f, from, to) => {
  assert.ok(f.change_set.includes(from), from)
  return wireOf(f, { text: f.change_set.replace(from, to) })
}

const RECORD = ['rr-invoice-deletes-60', 'rr-invoice-redates-60', 'rr-mixed-deletes-60', 'rr-delete-and-void-40']
const ENTRY = ['er-invoice-amounts-60', 'er-invoice-creates-60', 'er-journal-creates-40', 'er-deposits-27']

describe('record-rows: one row per entry, read from the text', () => {
  for (const name of RECORD) {
    it(`${name}: drawn, one row per change with the result's fingerprints, the TOTALS table the payload's`, () => {
      const f = fx(name)
      const { set, tree } = view(f)

      assert.equal(f.ledger_change_set.layout, 'record-rows')
      assert.deepEqual(f.ledger_change_set.items, [])
      assert.ok(set, 'parsed')
      assert.deepEqual(set.problems, [])
      assert.deepEqual(ui.assess(set), { ok: true, reasons: [] })
      assert.ok(set.items.every(item => agreesWithText(item).agrees))
      assert.equal(set.kind, 'rows')
      assert.equal(set.count, f.count)
      assert.deepEqual(set.items.map(i => i.fingerprint), f.items.map(i => i.fingerprint))
      assert.deepEqual(set.rows.totals.map(t => [t.group, t.count, t.total, t.open]), f.ledger_change_set.record_rows.totals.map(t => [t.entity, t.count, t.total, t.open]))
      assert.equal(attr(tree, 'data-change-set-rows', f.count).length, 1)
      assert.equal(attr(tree, 'data-change-set-row').length, f.count)
      assert.ok(attr(tree, 'data-action', 'approve').length === 1 && attr(tree, 'data-action', 'skip').length === 1)
    })
  }

  it('deletes say DELETE, are destructive and ask once more; the accounts the journal entries touch are drawn', () => {
    const { set, tree } = view(fx('rr-mixed-deletes-60'))

    assert.equal(set.destructive, 60)
    assert.match(set.rows.warnings[0], /^DELETE: every entry below is removed/)
    assert.equal(set.rows.accounts.rows.length, 4)
    assert.equal(set.rows.accounts.total.debit, set.rows.accounts.total.credit)
    assert.equal(attr(tree, 'data-rows-accounts', 4).length, 1)
    assert.equal(attr(tree, 'data-action', 'approve')[0].props.style.background, '#dc2626', 'the danger button')
  })

  it('a re-date shows the date now -> new on every row', () => {
    const { set } = view(fx('rr-invoice-redates-60'))

    assert.equal(set.rows.kind, 'update')
    assert.deepEqual(set.rows.fields, ['TxnDate'])
    assert.ok(set.items.every(row => / -> /.test(row.date)))
  })

  it('falls back to the native card on any mismatch', () => {
    const f = fx('rr-invoice-deletes-60')
    const row = f.change_set.split('\n').find(line => /^ {3}2 /.test(line))
    const total = / (\d{3}\.\d\d) /.exec(row)[1]

    assert.ok(!drawn(parseChangeSetCard(edited(f, row, row.replace(total, `${total.slice(0, 2)}${total[2] === '9' ? '8' : '9'}${total.slice(3)}`)))), 'a row amount changed in the text')
    assert.ok(!drawn(parseChangeSetCard(edited(f, '\n     3003:Job 3003 | open 0.00 | 1 link', ''))), 'a row\'s wrapped line missing')
    assert.ok(!drawn(parseChangeSetCard(edited(f, '   3 c5117f635c5b', '   4 c5117f635c5b'))), 'rows out of order')
    const items = copy(f.items)
    items[5].fingerprint = '000000000000'
    assert.ok(!drawn(parseChangeSetCard(wireOf(f, { resultItems: items }))), 'a fingerprint that is not the result\'s')
    const ledger = copy(f.ledger_change_set)
    ledger.record_rows.totals[0].total = '1.00'
    assert.ok(!drawn(parseChangeSetCard(wireOf(f, { ledger }))), 'a TOTALS row that is not the payload\'s')
    assert.ok(!drawn(parseChangeSetCard(edited(f, '*** DELETE: every entry below', '*** VOID: every entry below'))), 'a warning that is not the rows\'')
  })
})

describe('entry-rows: one title row per entry, then its changed lines', () => {
  for (const name of ENTRY) {
    it(`${name}: drawn, every row and sub-row placed, the TOTALS table the payload's`, () => {
      const f = fx(name)
      const { set, tree } = view(f)

      assert.equal(f.ledger_change_set.layout, 'entry-rows')
      assert.ok(set, 'parsed')
      assert.deepEqual(set.problems, [])
      assert.deepEqual(ui.assess(set), { ok: true, reasons: [] })
      assert.equal(set.count, f.count)
      assert.deepEqual(set.items.map(i => i.fingerprint), f.items.map(i => i.fingerprint))
      assert.deepEqual(set.rows.notes, f.ledger_change_set.entry_rows.notes)
      assert.deepEqual(set.rows.totals.map(t => [t.operation, t.group, t.count, t.after]), f.ledger_change_set.entry_rows.totals.map(t => [t.operation, t.entity, t.count, t.after]))
      assert.equal(attr(tree, 'data-change-set-row').length, f.count)
      assert.ok(attr(tree, 'data-rows-sub').length >= f.count, 'every entry has its line rows')
    })
  }

  it('a changed invoice line says now -> new; a deposit line names the entry it links and whose it is; a journal entry has its accounts', () => {
    const amounts = view(fx('er-invoice-amounts-60')).set
    assert.ok(amounts.items[1].subs.some(s => s.text === 'L1 Freight Income 101.00 -> 111.00' || /^L1 Freight Income [\d.]+ -> [\d.]+$/.test(s.text)))
    assert.ok(amounts.items[1].parts.includes('total 406.00 -> 416.00'))
    const deposits = view(fx('er-deposits-27')).set
    assert.ok(deposits.items[0].subs.map(s => s.text).includes('L1 Payment 41000 500.00 | Customer 3000:Job 3000'))
    const journals = view(fx('er-journal-creates-40')).set
    assert.ok(journals.items.every(row => row.subs.every(s => s.kind === 'account')))
    assert.equal(journals.items[0].subs[0].debit, '274.02')
  })

  it('falls back to the native card on any mismatch', () => {
    const f = fx('er-invoice-amounts-60')

    assert.ok(!drawn(parseChangeSetCard(edited(f, 'total 406.00 -> 416.00', 'total 406.00 -> 417.00'))), 'a title total that does not add up')
    const ledger = copy(f.ledger_change_set)
    ledger.entry_rows.notes = ['On every new Invoice line: something else.']
    assert.ok(!drawn(parseChangeSetCard(wireOf(f, { ledger }))), 'notes that are not the payload\'s')
    const j = fx('er-journal-creates-40')
    assert.ok(!drawn(parseChangeSetCard(edited(j, '6 lines, balanced', '6 lines, NOT BALANCED'))), 'a journal title the accounts contradict')
  })
})

describe('apply-ar with items: [] (rows in the text only)', () => {
  it('the 60-payment card is read from its text into the AR card and held to it line for line', () => {
    const f = fx('ar-raised-60')
    const { set, tree } = view(f)

    assert.deepEqual(f.ledger_change_set.items, [])
    assert.ok(set)
    assert.deepEqual(set.problems, [])
    assert.deepEqual(ui.assess(set), { ok: true, reasons: [] })
    assert.equal(set.kind, 'ar')
    assert.equal(set.ar.fromText, true)
    assert.equal(set.count, 60)
    assert.deepEqual(set.items.map(i => i.fingerprint), f.items.map(i => i.fingerprint))
    assert.equal(attr(tree, 'data-change-set-row').length, 60)
  })

  it('the 20-payment card still comes with its rows and is drawn as before', () => {
    const set = view(fx('ar-raised-20')).set

    assert.ok(drawn(set))
    assert.equal(set.ar.fromText, undefined)
  })

  it('falls back to the native card on any mismatch', () => {
    const f = fx('ar-raised-60')

    assert.ok(!drawn(parseChangeSetCard(edited(f, '    800.00     200.00     600.00 Inv 21003', '    800.00     201.00     599.00 Inv 21003'))), 'an amount that breaks the item\'s net')
    const items = copy(f.items)
    items[3].fingerprint = 'aaaaaaaaaaaa'
    assert.ok(!drawn(parseChangeSetCard(wireOf(f, { resultItems: items }))), 'a fingerprint that is not the result\'s')
    const ledger = copy(f.ledger_change_set)
    ledger.ar.charges = '12,000.01'
    assert.ok(!drawn(parseChangeSetCard(wireOf(f, { ledger }))), 'totals that are not the rows\'')
  })
})

describe('bundle: several sets under one approval, a page per set', () => {
  it('bundle-10: the set list is the result\'s sets, ten pages cover the text, every page drawn by its own layout', () => {
    const f = fx('bundle-10')
    const { set, tree } = view(f)

    assert.ok(f.change_set.split('\n').length > 400, 'longer than 0.1.20 read (400 lines): the 600-line card')
    assert.equal(set.text, f.change_set, 'read whole')
    assert.ok(set)
    assert.deepEqual(set.problems, [])
    assert.deepEqual(ui.assess(set), { ok: true, reasons: [] })
    assert.equal(set.kind, 'bundle')
    assert.equal(set.sets, 10)
    assert.equal(set.count, f.count)
    assert.deepEqual(set.pages.map(p => [p.set, p.fingerprint, p.what, p.count]), f.sets.map(s => [s.set, s.fingerprint, s.what, s.count]))
    assert.deepEqual(set.pages.map(p => p.card ? p.card.kind ?? 'full' : 'text'), ['rows', 'rows', 'rows', 'full', 'text', 'full', 'rows', 'rows', 'text', 'rows'])
    // the list, with a jump to each page
    assert.equal(attr(tree, 'data-bundle-set').length, 10)
    assert.deepEqual(attr(tree, 'data-bundle-set').map(n => n.props['data-bundle-set']), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    assert.equal(attr(tree, 'data-bundle-jump').length, 10)
    assert.equal(attr(tree, 'data-bundle-page', 1).length, 1)
    // approve / reject: the whole bundle, asked once more (it deletes and voids)
    assert.equal(textOf(attr(tree, 'data-action', 'approve')[0]), 'Approve all 10 sets')
    assert.equal(textOf(attr(tree, 'data-action', 'skip')[0]), 'Reject all 10 sets')
    assert.ok(set.destructive > 0)
  })

  it('each page draws the set with its own layout (previous / next / jump land on it)', () => {
    const f = fx('bundle-10')
    const set = parseChangeSetCard(wireOf(f))

    set.pages.forEach((page, i) => {
      const tree = walk(ui.__bundle({ c: {}, set, start: i }))

      assert.equal(attr(tree, 'data-bundle-page', page.set).length, 1, `page ${i + 1}`)
      assert.equal(attr(tree, 'data-bundle-position', String(i + 1)).length, 1)
      assert.equal(attr(tree, 'data-bundle-prev')[0].props.disabled, i === 0)
      assert.equal(attr(tree, 'data-bundle-next')[0].props.disabled, i === set.pages.length - 1)
      if (!page.card) {
        assert.equal(walk(attr(tree, 'data-bundle-page-text')[0]).text.join(''), page.text, 'a page with no model shows its text exactly')
      }
      else if (page.card.kind === 'rows') {
        assert.equal(attr(tree, 'data-change-set-rows', page.count).length, 1)
      }
    })
  })

  it('a page with no model (no room in the result) is drawn as plain text only when it is byte for byte the gateway\'s page, else the whole bundle is native', () => {
    const f = fx('bundle-10')
    const set = parseChangeSetCard(wireOf(f))
    const bare = f.sets.filter(s => s.ledger_change_set === null && !['record-rows', 'entry-rows'].includes(s.layout))

    assert.ok(bare.length >= 1, 'the fixture has such a page')
    for (const s of bare) {
      const tree = walk(ui.__bundle({ c: {}, set, start: s.set - 1 }))
      const shown = attr(tree, 'data-bundle-page-text')

      assert.equal(shown.length, 1)
      assert.equal(walk(shown[0]).text.join(''), f.change_set.split('\n').slice(s.first_line - 1, s.last_line).join('\n'), `set ${s.set}: the gateway's lines first_line..last_line, exactly`)
    }
    // the same page with a character the card would have to escape (a zero-width space), a tab, or a trailing space: not shown verbatim, so the native card
    const lines = f.change_set.split('\n')
    const at = lines.findIndex((line, i) => i >= bare[0].first_line - 1 && i < bare[0].last_line && /\S \S/.test(line))
    for (const [label, change] of [['zero-width space', line => `${line.slice(0, 10)}\u200b${line.slice(10)}`], ['tab', line => line.replace(' ', '\t')], ['trailing space', line => `${line} `]]) {
      const text = [...lines.slice(0, at), change(lines[at]), ...lines.slice(at + 1)].join('\n')
      assert.ok(!drawn(parseChangeSetCard(wireOf(f, { text }))), label)
    }
  })

  it('a rows page with no model is read from its text with the same checks', () => {
    const brief = parseChangeSetCard(wireOf(fx('bundle-brief-10')))
    const textRows = brief.pages.filter(p => p.drawn === 'text-rows')

    assert.ok(textRows.length >= 1)
    assert.ok(textRows.every(p => p.card && p.card.problems.length === 0))
  })

  it('bundle-4 (gateway 9200b6b87: its journal-entry deletes keep their own short journal summary, `brief`) is drawn, the brief page read against its text', () => {
    const f = fx('bundle-4')
    const set = parseChangeSetCard(wireOf(f))

    assert.equal(f.sets[0].ledger_change_set.brief, true)
    assert.ok(drawn(set))
    assert.deepEqual(set.pages.map(p => p.card ? p.card.kind ?? 'full' : 'text'), ['journal', 'full', 'rows', 'text'])
    assert.deepEqual(set.pages[0].card.problems, [])
    assert.ok(set.pages[0].card.items.some(item => item.brief))
  })

  it('a bundle refused as too large to show (bundle_too_large_to_show) draws no card at all', () => {
    const refused = fixture('rows-bundles/bundle-refused-300')
    const event = { payload: { args: {}, name: 'mcp__estie__estmere_qbo_api_preview', result: { result: JSON.stringify(refused) }, tool_id: 'call-refused' }, session_id: 's1', type: 'tool.complete' }

    assert.equal(refused.reason, 'bundle_too_large_to_show')
    assert.ok(Number.isInteger(refused.fit_sets) && Array.isArray(refused.set_lines))
    assert.ok(!('preview_id' in refused) && !('change_set' in refused) && !('data' in refused && refused.data && refused.data.change_set))
    assert.equal(previewFromEvent(event), null, 'nothing reaches the store, so no card is drawn and the native card is untouched')
  })

  it('a page with the short journal summary (`brief`) is drawn (0.1.34: before, the whole bundle fell to the native card, which 0.1.31 made Reject-only)', () => {
    const set = parseChangeSetCard(wireOf(fx('bundle-brief-10')))

    assert.equal(fx('bundle-brief-10').sets[0].ledger_change_set.brief, true)
    assert.ok(drawn(set))
    assert.equal(set.pages[0].card.items.filter(item => item.brief).length, 3)
  })

  it('a brief page whose table no longer adds up is not drawn, and neither is the bundle', () => {
    const f = fx('bundle-brief-10')
    const lines = f.change_set.split('\n')
    const at = lines.findIndex(line => /^6000 Job Costs:Job Cost 1000 \(id 1000\) +\d+ +[\d,]+\.\d\d +[\d,]+\.\d\d$/.test(line))
    assert.ok(at > 0)
    const bumped = lines[at].replace(/(\d)\.(\d\d)( +[\d,]+\.\d\d)$/, (m, a, b, rest) => `${(Number(a) + 1) % 10}.${b}${rest}`)
    assert.notEqual(bumped, lines[at])
    assert.ok(!drawn(parseChangeSetCard(wireOf(f, { text: [...lines.slice(0, at), bumped, ...lines.slice(at + 1)].join('\n') }))))
  })

  it('falls back to the native card on any mismatch', () => {
    const f = fx('bundle-10')
    const sets = copy(f.sets)

    const lines = f.change_set.split('\n')
    const at = f.sets[1].first_line + 20
    assert.ok(!drawn(parseChangeSetCard(wireOf(f, { text: [...lines.slice(0, at), ...lines.slice(at + 1)].join('\n') }))), 'a line of a page missing')
    sets[2].what = '20 update Invoice, lines 8,023.00 -> 9,223.00'
    assert.ok(!drawn(parseChangeSetCard(wireOf(f, { sets }))), 'a set list that is not the text\'s')
    const moved = copy(f.sets)
    moved[4].first_line += 1
    assert.ok(!drawn(parseChangeSetCard(wireOf(f, { sets: moved }))), 'pages that do not cover the text')
    assert.ok(!drawn(parseChangeSetCard(wireOf(f, { sets: f.sets.slice(0, 9) }))), 'a set missing')
    assert.ok(!drawn(parseChangeSetCard(wireOf(f, { fingerprint: '000000000000' }))), 'a bundle fingerprint that is not the text\'s')
    const tampered = copy(f.sets)
    tampered[1].ledger_change_set.record_rows.totals[0].count = 29
    assert.ok(!drawn(parseChangeSetCard(wireOf(f, { sets: tampered }))), 'a page whose model disagrees with its text')
  })

  it('the live tool.complete event carries the sets and the result\'s own items to the card', () => {
    const b = previewFromEvent(previewEvent(fx('bundle-10').preview_id, fx('bundle-10')))
    assert.ok(b && Array.isArray(b.wire.sets) && b.wire.sets.length === 10)
    const r = previewFromEvent(previewEvent(fx('rr-invoice-deletes-60').preview_id, fx('rr-invoice-deletes-60')))
    assert.ok(r && r.wire.resultItems.length === 60 && r.wire.resultItems[0].fingerprint === fx('rr-invoice-deletes-60').items[0].fingerprint)
  })
})

const textOf = node => walk(node).text.join('')

describe('review files on bundles and row cards (RJ, Dec 26: a 3-set Brookens bundle had files but no buttons)', () => {
  const files = fp => ({
    pdf: { fetch_id: 'pdf-aaaaaaaa', name: `qbo-preview-${fp}.pdf`, size: 2048, sha256: 'a'.repeat(64), mime_type: 'application/pdf', pages: 3 },
    csv: { fetch_id: 'csv-bbbbbbbb', name: `qbo-preview-${fp}.csv`, size: 1024, sha256: 'b'.repeat(64), mime_type: 'text/csv', rows: 9 },
    expires_in_seconds: 1800
  })
  for (const name of ['bundle-10', 'er-invoice-amounts-60']) {
    it(`${name}: the Preview PDF / Download CSV bar sits above the card's body`, () => {
      const f = fx(name)
      const set = parseChangeSetCard(wireOf(f))
      const review = { files: reviewFilesOf(files(f.fingerprint), f.fingerprint), open: async () => ({ note: '', ok: true }), saved: [] }
      assert.ok(review.files.pdf && review.files.csv)
      const tree = walk(ui.__view({ previewId: f.preview_id, review, sessionId: 's1', set, store: store(f) }))
      assert.equal(attr(tree, 'data-review-top', set.kind).length, 1)
      assert.equal(attr(tree, 'data-review-files', f.fingerprint).length, 1)
      assert.match(tree.text.join(' '), /Preview PDF \(2 KB · 3 pages\)/)
      assert.equal(attr(view(f).tree, 'data-review-files').length, 0, 'no review files: no bar')
    })
  }
})
