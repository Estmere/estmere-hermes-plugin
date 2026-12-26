// The exact-field rows (`Line[#0].SalesItemLineDetail.Qty` and the like) fold away (RJ, Dec 24: "the structured human friendly at the top is great, but then all
// the individual data below was just unnecessary"). They sit in a closed <details> titled `Exact fields (N)`, the way the Double card folds `Exact call (ids)`;
// opening it shows the same rows as before. What the card checks against the text, its buttons and the native-card fallback are unchanged.
// Fixtures: real small invoice previews made by estie-connector-gateway's own code (tests/fixtures/exact-fields/make_fixtures.py).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { agreesWithText, parseChangeSetCard } from '../../src/features/qbo-change-sets/model.js'
import { fixture } from './helpers.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const src = join(here, '../../src/features/qbo-change-sets')
const shim = `export const createElement = (type, props, ...children) => ({ type, props: { ...(props || {}), children: children.flat(Infinity) } })
export const useState = init => [typeof init === 'function' ? init() : init, () => {}]
export const useEffect = () => {}
export const useSyncExternalStore = (_s, snap) => snap()`
const asUrl = text => `data:text/javascript;base64,${Buffer.from(text).toString('base64')}`
const ui = await import(asUrl(`${readFileSync(join(src, 'ui.js'), 'utf8')
  .replace("from 'react'", `from '${asUrl(shim)}'`)
  .replace("from './model.js'", `from '${pathToFileURL(join(src, 'model.js')).href}'`)}\nexport { ChangeSetView as __view }`))

/** Every element and the visible text of a rendered tree; `skip` leaves out the subtrees it matches (their text included). */
function walk(node, skip = () => false, out = { nodes: [], text: [] }) {
  if (node === null || node === undefined || node === false || node === true) return out
  if (Array.isArray(node)) { node.forEach(n => walk(n, skip, out)); return out }
  if (typeof node !== 'object') { out.text.push(String(node)); return out }
  if (typeof node.type === 'function') return walk(node.type(node.props), skip, out)
  if (skip(node)) return out
  out.nodes.push(node)
  walk(node.props.children, skip, out)
  return out
}
const textOf = node => walk(node).text.join('')

function render(name) {
  const fx = fixture(name)
  const set = parseChangeSetCard({ fingerprint: fx.fingerprint, ledger: fx.ledger_change_set, schema: fx.ledger_change_set.schema, text: fx.change_set })
  const store = { subscribe: () => () => {}, snapshot: () => 0, statusOf: () => ({ kind: 'pending' }), cardsFor: () => [{ previewId: fx.preview_id, requestId: 'r1' }], routeOf: () => 'c', claim: () => () => {}, decide: async () => true }
  const root = ui.__view({ previewId: fx.preview_id, sessionId: 's1', set, store })
  const isFold = n => n.type === 'details' && 'data-exact-fields' in n.props
  const all = walk(root)
  const outside = walk(root, isFold)

  return { set, card: set.items[0], folds: all.nodes.filter(isFold), all, outside, outsideText: outside.text.join(' ') }
}

describe('exact-field rows are folded: closed by default, the same rows inside (RJ, Dec 24)', () => {
  // What stays open above the fold (rows that name what the entry or a line points at); everything else is folded. Explicit per fixture.
  // review of c141258 (P1-1): rows from WHAT THIS SETS / WHAT CHANGES / THE ENTRY AS IT IS NOW and the recorded total are never folded; only the ALSO ...
  // (exact fields) rows are, and of those not a ...Ref, an amount or Active
  const OPEN = {
    'ef-invoice-create': ['CustomerRef', 'DueDate'],
    // RJ, Dec 26: the recorded total is not drawn, and a delete or void draws no field list (the entry is drawn above it)
    'ef-invoice-update': [],
    'ef-invoice-delete': [],
    'ef-deposit-create': ['DepositToAccountRef', 'Line[#0].LinkedTxn[#0].TxnId', 'Line[#0].LinkedTxn[#0].TxnLineId', 'Line[#0].LinkedTxn[#0].TxnType',
      'Line[#1].DepositLineDetail.Entity.type', 'Line[#1].DepositLineDetail.Entity.value']
  }
  const rowsOf = node => walk(node).nodes.filter(n => n.type === 'tbody').flatMap(n => n.props.children).filter(n => n && n.type === 'tr').map(tr => tr.props.children.filter(Boolean).map(textOf))

  for (const [name, op] of [['ef-invoice-create', 'create'], ['ef-invoice-update', 'update'], ['ef-invoice-delete', 'delete'], ['ef-deposit-create', 'create']]) {
    it(`${name}: link rows open, the rest in one closed "Exact fields (N)" fold; row order and text unchanged`, () => {
      const { set, card, folds, all, outside, outsideText } = render(`exact-fields/${name}`)

      // still drawn by the plugin, still held to the gateway text
      assert.deepEqual(ui.assess(set), { ok: true, reasons: [] }, `${name}: drawn`)
      assert.ok(agreesWithText(card).agrees, `${name}: agrees with the text`)
      assert.equal(card.operation, op)
      assert.ok(card.fields.length >= 3, `${name}: the fixture carries exact rows`)

      const asRow = f => (op === 'update' ? [f.path, f.was || '(none)', f.now || '(none)'] : [f.path, f.now || '(none)'])
      const shown = op === 'delete' ? [] : card.fields.filter(f => !/^Recorded total\b/.test(f.path))
      const wantOpen = shown.filter(f => OPEN[name].includes(f.path)).map(asRow)
      const wantFolded = shown.filter(f => !OPEN[name].includes(f.path)).map(asRow)
      assert.ok(!walk(all.nodes[0]).text.join(' ').includes('Recorded total'), `${name}: no recorded total drawn`)
      if (op === 'delete') assert.ok(!all.nodes.some(n => n.props && n.props['data-change-set-fields'] !== undefined), `${name}: no field list on a delete`)
      assert.equal(wantOpen.length, OPEN[name].length, `${name}: every expected open row is in the card`)

      // the open rows: drawn as today, outside any fold, above it, in the gateway's order
      const openTable = outside.nodes.find(n => n.props['data-change-set-fields'] === 'open')
      if (wantOpen.length) {
        assert.ok(openTable, `${name}: an open exact-field table`)
        assert.deepEqual(rowsOf(openTable), wantOpen, `${name}: open rows`)
        assert.match(walk(openTable).text.join(' '), op === 'update' ? /Also changes \(exact fields, before → after\)/ : op === 'create' ? /Also sets \(exact fields\)/ : /Also in the entry/)
        if (folds.length) assert.ok(all.nodes.indexOf(openTable) < all.nodes.indexOf(folds[0]), `${name}: open rows above the fold`)
      } else assert.equal(openTable, undefined, `${name}: no open table`)

      // the folded rows: closed by default, N counts only them, the same rows when opened
      assert.equal(folds.length, wantFolded.length ? 1 : 0, `${name}: one fold when there are rows to fold`)
      if (!wantFolded.length) return
      const fold = folds[0]
      assert.ok(!fold.props.open, `${name}: closed by default`)
      assert.equal(textOf(fold.props.children.find(n => n && n.type === 'summary')), `Exact fields (${wantFolded.length})`)
      assert.deepEqual(rowsOf(fold), wantFolded, `${name}: folded rows`)

      // nothing folded shows while closed; the human-friendly top and the buttons stay outside the fold
      for (const [path] of wantFolded) assert.ok(!outsideText.includes(path), `${name}: ${path} is folded`)
      for (const [path] of wantOpen) assert.ok(outsideText.includes(path), `${name}: ${path} is open`)
      assert.ok(outside.nodes.some(n => n.props['data-action'] === 'approve'), `${name}: Approve outside the fold`)
      assert.ok(outside.nodes.some(n => n.props['data-action'] === 'skip'), `${name}: Reject outside the fold`)
      assert.match(outsideText, /Why/)
    })
  }

  // P1-1 (review of c141258): the card's main change is never behind the closed fold
  for (const [name, visible] of [
    ['customer-rename', ['DisplayName', 'North Holdings LLC']],
    ['payment-create', ['TotalAmt', '120.0', 'CustomerRef', 'Beacon Lease']],
    ['payment-with-credit', ['TotalAmt', '1000.0', 'Payment amount', '1,000.00']],
    ['exact-fields/ef-transfer-create', ['Amount', '1234.5', 'FromAccountRef', '1200 Accounts Receivable', 'ToAccountRef', '4000 Sales']],
    ['exact-fields/ef-billpayment-create', ['TotalAmt', '100.0', 'VendorRef', 'Shipper Inc', 'CheckPayment.BankAccountRef', '1010 Operating (id 41)']]
  ]) {
    it(`${name}: what it writes is readable with the fold closed`, () => {
      const { set, card, folds, outsideText } = render(name)

      assert.deepEqual(ui.assess(set), { ok: true, reasons: [] }, `${name}: drawn`)
      for (const v of visible) assert.ok(outsideText.includes(v), `${name}: ${v} is outside the fold`)
      for (const f of folds) for (const [path] of rowsOf(f)) assert.ok(card.fields.some(x => x.path === path && x.exact), `${name}: only exact-section rows are folded (${path})`)
    })
  }

  it('inside the exact section: any ...Ref, any amount and Active stay open; quantities and prices fold', () => {
    const fx = JSON.parse(JSON.stringify(fixture('exact-fields/ef-invoice-update')))
    const set = parseChangeSetCard({ fingerprint: fx.fingerprint, ledger: fx.ledger_change_set, schema: fx.ledger_change_set.schema, text: fx.change_set })
    const card = set.items[0]
    // drawing only: rows as an update's exact section would carry them
    card.fields = [...card.fields, ...[['Active', 'True', 'False'], ['CashBack.Amount', '0', '50.00'], ['CashBack.AccountRef', '(none)', '1010 Operating'], ['Line[Id=1].SalesItemLineDetail.ItemRef', 'Freight Income', 'Shipping Income'], ['Line[Id=1].Amount', '120', '130'], ['TotalAmt', '900', '9000']].map(([path, was, now]) => ({ path, was, now, exact: true }))]
    const store = { subscribe: () => () => {}, snapshot: () => 0, statusOf: () => ({ kind: 'pending' }), cardsFor: () => [{ previewId: fx.preview_id, requestId: 'r1' }], routeOf: () => 'c', claim: () => () => {}, decide: async () => true }
    const root = ui.__view({ previewId: fx.preview_id, sessionId: 's1', set, store })
    const fold = walk(root).nodes.find(n => n.type === 'details')
    const outside = walk(root, n => n.type === 'details').text.join(' ')

    for (const v of ['Active', 'CashBack.Amount', '50.00', 'CashBack.AccountRef', 'Line[Id=1].SalesItemLineDetail.ItemRef', 'Line[Id=1].Amount', '9000']) assert.ok(outside.includes(v), v)
    assert.deepEqual(rowsOf(fold).map(r => r[0]), ['Line[Id=1].SalesItemLineDetail.Qty', 'Line[Id=1].SalesItemLineDetail.UnitPrice'])
  })

  it('the deposit: the lines table prints "-" for both lines, so what each line links to is readable without opening anything', () => {
    const { outsideText } = render('exact-fields/ef-deposit-create')

    for (const s of ['800', 'Payment', 'Customer', '60', '1010 Operating']) assert.ok(outsideText.includes(s), s)
    assert.ok(!outsideText.includes('1042'), 'the check number is folded')
  })

  it('nothing left to fold: no fold at all (only link rows)', () => {
    const fx = JSON.parse(JSON.stringify(fixture('exact-fields/ef-deposit-create')))
    const set = parseChangeSetCard({ fingerprint: fx.fingerprint, ledger: fx.ledger_change_set, schema: fx.ledger_change_set.schema, text: fx.change_set })
    set.items[0].fields = set.items[0].fields.filter(f => !f.path.includes('CheckNum'))
    const store = { subscribe: () => () => {}, snapshot: () => 0, statusOf: () => ({ kind: 'pending' }), cardsFor: () => [{ previewId: fx.preview_id, requestId: 'r1' }], routeOf: () => 'c', claim: () => () => {}, decide: async () => true }
    const tree = walk(ui.__view({ previewId: fx.preview_id, sessionId: 's1', set, store }))

    assert.equal(tree.nodes.filter(n => n.type === 'details').length, 0)
    assert.equal(rowsOf(tree.nodes.find(n => n.props['data-change-set-fields'] === 'open')).length, 6)
  })

  it('the invoice update keeps its structured top (WHAT CHANGES row, after/before lines) outside the fold', () => {
    const { outsideText } = render('exact-fields/ef-invoice-update')

    assert.match(outsideText, /Freight Income/)
    assert.match(outsideText, /Shipping Income/)
  })

  it('journal / entry-summary layouts: the header exact fields fold the same way (line-level counts stay as they were)', () => {
    const { card, folds, outside, outsideText } = render('journal-summary/js-project-500')

    assert.equal(card.exact.length, 4)
    assert.equal(folds.length, 1)
    assert.ok(!folds[0].props.open)
    assert.equal(textOf(folds[0].props.children.find(n => n && n.type === 'summary')), 'Exact fields (4)')
    const inside = walk(folds[0])
    const kv = inside.nodes.find(n => 'data-journal-exact' in n.props)
    assert.equal(kv.props.children.length, card.exact.length)
    for (const [k] of card.exact) assert.ok(!outsideText.includes(k), `${k} is folded`)
    assert.ok(outside.nodes.some(n => 'data-journal-exact-lines' in n.props), 'line-level fields unchanged')
  })

  it('journal / entry-summary layouts: link rows stay open above the fold there too, order kept, N counts the folded rows', () => {
    const fx = fixture('journal-summary/js-project-500')
    const set = parseChangeSetCard({ fingerprint: fx.fingerprint, ledger: fx.ledger_change_set, schema: fx.ledger_change_set.schema, text: fx.change_set })
    const exact = set.items[0].exact
    // drawing-only check: a link row and a customer ref among the four custom-field rows
    set.items[0].exact = [exact[0], ['Line[#3].LinkedTxn[#0].TxnId', '4100'], exact[1], ['CustomerRef', 'Acme Retail'], exact[2], exact[3]]
    const store = { subscribe: () => () => {}, snapshot: () => 0, statusOf: () => ({ kind: 'pending' }), cardsFor: () => [{ previewId: fx.preview_id, requestId: 'r1' }], routeOf: () => 'c', claim: () => () => {}, decide: async () => true }
    const root = ui.__view({ previewId: fx.preview_id, sessionId: 's1', set, store })
    const all = walk(root)
    const fold = all.nodes.find(n => n.type === 'details')
    const open = all.nodes.find(n => 'data-journal-exact-open' in n.props)
    const keys = node => walk(node).nodes.find(n => 'data-journal-exact' in n.props).props.children.map(f => f.props.label)

    assert.deepEqual(keys(open), ['Line[#3].LinkedTxn[#0].TxnId', 'CustomerRef'])
    assert.deepEqual(keys(fold), exact.map(([k]) => k))
    assert.equal(textOf(fold.props.children.find(n => n && n.type === 'summary')), 'Exact fields (4)')
    assert.ok(all.nodes.indexOf(open) < all.nodes.indexOf(fold))
  })

  it('a card with no exact rows draws no fold', () => {
    assert.equal(render('je-edit').folds.length, 0)
    assert.equal(render('entry-summary/es-invoice-update').folds.length, 0)
  })
})
