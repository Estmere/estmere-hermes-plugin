// `brief` journal summaries (gateway 2558b6d47, Dec 24): when a set of journal entries does not fit one card line by line, each small entry is drawn as a
// short block (qbo_changeset.brief_lines): its Change row with date and line count, its reason, its header fields, an account table with no title, and one
// notes paragraph that starts with the table's balance sentence. The payload carries only the entry's totals (`display.totals`) and the set says
// `"brief": true`. Until 0.1.34 the plugin did not read it and showed the native card; since 0.1.31 the native card is Reject-only, so such a set could
// not be approved at all (RJ, Dec 29: a 3-entry cleanup refused three times). The fixtures are real previews made by the gateway's own code with synthetic
// data (tests/fixtures/journal-summary/make_brief_fixtures.py).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { agreesWithText, isApprovalFor, parseChangeSetCard, previewFromEvent } from '../../src/features/qbo-change-sets/model.js'
import { fixture, previewEvent } from './helpers.mjs'

const BRIEF = ['brief-creates-15', 'brief-mixed-deletes-creates', 'brief-with-large']
const fx = name => fixture(`journal-summary/${name}`)
const wireOf = (f, patch = {}) => ({ fingerprint: f.fingerprint, ledger: f.ledger_change_set, schema: f.ledger_change_set.schema, text: f.change_set, ...patch })
const copy = value => JSON.parse(JSON.stringify(value))

const here = dirname(fileURLToPath(import.meta.url))
const src = join(here, '../../src/features/qbo-change-sets')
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
const view = (f, state = [0, false]) => {
  globalThis.__state = [undefined, ...state]
  globalThis.__n = 0
  const set = parseChangeSetCard(wireOf(f))
  const store = { subscribe: () => () => {}, snapshot: () => 0, statusOf: () => ({ kind: 'pending' }), cardsFor: () => [{ previewId: f.preview_id, requestId: 'r1' }], routeOf: () => 'c', claim: () => () => {}, decide: async () => true }
  const tree = walk(ui.__view({ previewId: f.preview_id, sessionId: 's1', set, store }))
  globalThis.__state = undefined
  return { set, text: tree.text.join(' '), tree }
}
const drawn = wire => {
  const set = parseChangeSetCard(wire)
  return set !== null && ui.assess(set).ok
}
/** The text with line `at` (0-based) replaced by `fn(line)`, or removed when fn returns null. */
const editLine = (text, at, fn) => {
  const lines = text.split('\n')
  const next = fn(lines[at])
  return [...lines.slice(0, at), ...(next === null ? [] : [next]), ...lines.slice(at + 1)].join('\n')
}
const lineOf = (text, test, from = 0) => text.split('\n').findIndex((line, i) => i >= from && test(line))

describe('brief journal summaries (`brief: true`): small entries of a large set, each read against its text', () => {
  it('every real gateway shape parses with no problems, every item agrees with the text, and assess() lets the card take over', () => {
    for (const name of BRIEF) {
      const f = fx(name)
      const set = parseChangeSetCard(wireOf(f))

      assert.equal(f.ledger_change_set.brief, true, name)
      assert.ok(set, `${name}: parsed`)
      assert.equal(set.kind, 'journal', name)
      assert.deepEqual(set.problems, [], name)
      assert.equal(set.count, f.ledger_change_set.count, name)
      assert.ok(set.items.every(item => agreesWithText(item).agrees), name)
      assert.deepEqual(ui.assess(set), { ok: true, reasons: [] }, name)
    }
  })

  it('reaches the store through the live tool.complete event, and the approval for the same text is recognised', () => {
    for (const name of BRIEF) {
      const f = fx(name)
      const got = previewFromEvent(previewEvent(f.preview_id, f))

      assert.ok(got, name)
      assert.equal(got.previewId, f.preview_id, name)
      assert.ok(isApprovalFor(`Server: estie    Tool: estmere_qbo_api_write\n${f.change_set}`, f.change_set), name)
    }
  })

  it('a small create: its header fields, its account table tied to the payload totals, its notes and line-level fields', () => {
    const f = fx('brief-creates-15')
    const set = parseChangeSetCard(wireOf(f))
    const item = set.items[0]
    const [s] = item.summaries
    const d = f.ledger_change_set.items[0].display

    assert.equal(item.brief, true)
    assert.equal(item.layout, 'summary')
    assert.equal(item.operation, 'create')
    assert.equal(item.docNumber, 'RB-000')
    assert.equal(item.lineCount, d.line_count)
    assert.deepEqual(item.sets, [['Adjustment', 'True'], ['PrivateNote', 'RB-000 month-end adjustments']])
    assert.equal(s.name, 'SUMMARY BY ACCOUNT')
    assert.deepEqual(s.total, { lines: d.line_count, debit: d.totals.debit, credit: d.totals.credit })
    assert.equal(s.accounts.length, 4)
    assert.equal(item.balanced, true)
    assert.match(item.meta, /^Names: \d+ customers? \(all verified in QuickBooks\)\. Lines with a memo: \d+\. ProjectRef on \d+ lines?/)
    assert.deepEqual(item.warnings, [])
  })

  it('small deletes: the entry as it is now, its facts, the destructive count, and each entry\'s link warning', () => {
    const set = parseChangeSetCard(wireOf(fx('brief-mixed-deletes-creates')))
    const deletes = set.items.filter(item => item.operation === 'delete')

    assert.equal(set.destructive, 3)
    assert.equal(deletes.length, 3)
    for (const item of deletes) {
      assert.equal(item.brief, true)
      assert.equal(item.summaries[0].name, 'SUMMARY BY ACCOUNT \u2014 THE ENTRY AS IT IS NOW')
      assert.ok(item.facts.some(([k]) => k === 'LinkedTxn'))
      assert.equal(item.sets.length, 0)
      assert.ok(item.warnings.some(w => /^This entry is linked to \d+ other entries/.test(w)), item.warnings.join(' | '))
    }
  })

  it('a large entry keeps its own account tables beside the brief blocks of the small ones', () => {
    const set = parseChangeSetCard(wireOf(fx('brief-with-large')))

    assert.equal(set.items[0].brief, false)
    assert.equal(set.items[0].summaries[0].total.lines, 300)
    assert.ok(set.items.slice(1).every(item => item.brief))
  })

  it('draws a brief item: its table, balance, line count and header fields (no exact-text fold)', () => {
    const { text, tree } = view(fx('brief-creates-15'))

    assert.ok(text.includes('Summary by account'), text.slice(0, 400))
    assert.ok(text.includes('Balanced'))
    assert.ok(text.includes('RB-000 month-end adjustments'))
    assert.ok(text.includes('What this sets'))
    assert.equal(tree.nodes.filter(n => n.props['data-journal-text-fold'] !== undefined).length, 0)
    assert.equal(tree.nodes.filter(n => n.props['data-journal-table'] !== undefined).length, 1)
  })
})

describe('brief journal summaries: anything that is not exactly the gateway\'s drawing is not drawn', () => {
  const f = fx('brief-creates-15')
  const text = f.change_set
  const firstRow = lineOf(text, line => line.startsWith('6000 Job Costs:Job Cost 1000 (id 1000)'))
  const firstTotal = lineOf(text, line => line.startsWith('Total '))

  it('an account row with another amount (rows no longer add up to the Total row)', () => {
    const t = editLine(text, firstRow, line => line.replace(/(\d)\.(\d\d)( +[\d,]+\.\d\d)$/, (m, a, b, rest) => `${(Number(a) + 1) % 10}.${b}${rest}`))
    assert.notEqual(t, text)
    assert.ok(!drawn(wireOf(f, { text: t })))
  })

  it('a Total row that is not the payload\'s totals, even when the rows add up to it', () => {
    const w = copy(f.ledger_change_set)
    w.items[0].display.totals.debit = '1.00'
    assert.ok(!drawn(wireOf(f, { ledger: w })))
  })

  it('a missing or changed note that small entries are summarized', () => {
    const at = lineOf(text, line => line.startsWith('Small journal entries are summarized'))
    assert.ok(at > 0)
    assert.ok(!drawn(wireOf(f, { text: editLine(text, at, () => null) })))
    assert.ok(!drawn(wireOf(f, { text: editLine(text, at, line => line.replace('Small', 'Large')) })))
  })

  it('a line the card does not place: an extra line in the notes, a stray header line, a lost balance sentence', () => {
    assert.ok(!drawn(wireOf(f, { text: editLine(text, firstTotal + 1, line => `${line}\nApproved by someone.`) })))
    assert.ok(!drawn(wireOf(f, { text: editLine(text, firstRow - 1, line => `  stray\n${line}`) })))
    assert.ok(!drawn(wireOf(f, { text: editLine(text, firstTotal + 1, line => line.replace('Debits and credits are equal: balanced. ', '')) })))
  })

  it('a `brief` that is not true, a brief item on an update, or summaries and totals together', () => {
    const notTrue = copy(f.ledger_change_set)
    notTrue.brief = 'yes'
    assert.equal(parseChangeSetCard(wireOf(f, { ledger: notTrue })), null)

    const noFlag = copy(f.ledger_change_set)
    delete noFlag.brief
    assert.equal(parseChangeSetCard(wireOf(f, { ledger: noFlag })), null, 'totals on a journal-summary item without the set flag')

    const update = copy(f.ledger_change_set)
    update.items[0].operation = 'update'
    assert.ok(!drawn(wireOf(f, { ledger: update })))

    const both = copy(f.ledger_change_set)
    both.items[0].display.summaries = []
    assert.equal(parseChangeSetCard(wireOf(f, { ledger: both })), null)
  })

  it('a Change row whose line count or date is not the payload\'s', () => {
    const at = lineOf(text, line => line.startsWith('Change:  CREATE JournalEntry (RB-000)'))
    assert.ok(!drawn(wireOf(f, { text: editLine(text, at, line => line.replace(/, (\d+) lines$/, (m, n) => `, ${Number(n) + 1} lines`)) })))
    assert.ok(!drawn(wireOf(f, { text: editLine(text, at, line => line.replace('dated 2026-10-31', 'dated 2026-10-30')) })))
  })

  it('an unbalanced brief create needs the gateway\'s refusal warning (and a balanced one must not carry it)', () => {
    const at = lineOf(text, line => line.startsWith('Debits and credits are equal: balanced.'), firstTotal)
    const t = editLine(text, at, line => `${line}\nWARNING: Debits 1.00 and credits 2.00 do not match; QuickBooks will refuse this entry.`)
    assert.ok(!drawn(wireOf(f, { text: t })))
  })
})
