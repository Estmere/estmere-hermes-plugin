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
  for (const [name, op] of [['ef-invoice-create', 'create'], ['ef-invoice-update', 'update'], ['ef-invoice-delete', 'delete']]) {
    it(`${op}: one closed "Exact fields (N)" fold holding every exact row; nothing else moved`, () => {
      const { set, card, folds, outside, outsideText } = render(`exact-fields/${name}`)

      // still drawn by the plugin, still held to the gateway text
      assert.deepEqual(ui.assess(set), { ok: true, reasons: [] }, `${name}: drawn`)
      assert.ok(agreesWithText(card).agrees, `${name}: agrees with the text`)
      assert.equal(card.operation, op)
      assert.ok(card.fields.length >= 3, `${name}: the fixture carries exact rows`)

      // closed by default, with a count
      assert.equal(folds.length, 1, `${name}: one fold`)
      const fold = folds[0]
      assert.ok(!fold.props.open, `${name}: closed by default`)
      const summary = fold.props.children.find(n => n && n.type === 'summary')
      assert.equal(textOf(summary), `Exact fields (${card.fields.length})`)

      // opened: the same rows as before (path, before, after for an update; path, value otherwise), in the gateway's order
      const inside = walk(fold)
      const rows = inside.nodes.filter(n => n.type === 'tbody').flatMap(n => n.props.children).filter(n => n && n.type === 'tr')
      const want = card.fields.map(f => (op === 'update' ? [f.path, f.was || '(none)', f.now || '(none)'] : [f.path, f.now || '(none)']))
      assert.deepEqual(rows.map(tr => tr.props.children.filter(Boolean).map(textOf)), want, `${name}: rows`)
      assert.match(inside.text.join(' '), op === 'update' ? /Also changes \(exact fields, before → after\)/ : op === 'create' ? /Also sets \(exact fields\)/ : /Also in the entry/)

      // nothing of those rows shows while closed; the human-friendly top and the buttons stay outside the fold
      for (const f of card.fields) assert.ok(!outsideText.includes(f.path), `${name}: ${f.path} is folded`)
      assert.ok(outside.nodes.some(n => n.props['data-action'] === 'approve'), `${name}: Approve outside the fold`)
      assert.ok(outside.nodes.some(n => n.props['data-action'] === 'skip'), `${name}: Reject outside the fold`)
      assert.match(outsideText, /Why/)
    })
  }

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

  it('a card with no exact rows draws no fold', () => {
    assert.equal(render('je-edit').folds.length, 0)
    assert.equal(render('entry-summary/es-invoice-update').folds.length, 0)
  })
})
