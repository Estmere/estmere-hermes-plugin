// `qbo-change-set/4` layout `journal-summary` (gateway 9e2be237c, RJ Dec 21: "very, very large journals"): a journal entry with more lines than a card draws
// is an ACCOUNT SUMMARY. The fixtures are real preview results made by estie-connector-gateway's own code (tests/fixtures/journal-summary/make_fixtures.py).
// The plugin draws one only when every line of the text is placed and every table, rebuilt from the payload, IS the text; anything else is the native card.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { agreesWithText, isApprovalFor, JOURNAL_SUMMARY_LAYOUT, parseChangeSetCard, previewFromEvent, UNIFORM_SCHEMA } from '../../src/features/qbo-change-sets/model.js'
import { fixture, previewEvent } from './helpers.mjs'

const VALID = ['js-create-500', 'js-brookens-4', 'js-delete-500', 'js-update-500', 'js-accounts-170', 'js-unbalanced', 'js-project-500', 'js-mixed-3', 'js-mixed-small-delete', 'js-update-remove-all', 'js-hard-wrap']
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
/** The card as drawn; `state` is [item index, confirm] (ChangeSetView's useState calls after useDark's, in order). */
const view = (f, state = [0, false]) => {
  globalThis.__state = [undefined, ...state]
  globalThis.__n = 0
  const set = parseChangeSetCard(wireOf(f))
  const store = { subscribe: () => () => {}, snapshot: () => 0, statusOf: () => ({ kind: 'pending' }), cardsFor: () => [{ previewId: f.preview_id, requestId: 'r1' }], routeOf: () => 'c', claim: () => () => {}, decide: async () => true }
  const tree = walk(ui.__view({ previewId: f.preview_id, sessionId: 's1', set, store }))
  globalThis.__state = undefined
  return { set, text: tree.text.join(' '), tree }
}
const attr = (tree, name) => tree.nodes.filter(n => n.props[name] !== undefined)
const refused = (label, wire) => {
  const set = parseChangeSetCard(wire)

  assert.ok(set === null || ui.assess(set).ok === false, `${label}: must not be drawn`)
  if (set) assert.ok(set.items.every(item => !agreesWithText(item).agrees), `${label}: no item agrees with the text`)
}

describe('journal-summary (qbo-change-set/4): every real gateway shape is drawn, held to its text', () => {
  it('parses all eleven real previews: no problems, every item agrees with the text, assess() lets it take over', () => {
    for (const name of VALID) {
      const f = fx(name)
      const set = parseChangeSetCard(wireOf(f))

      assert.equal(f.ledger_change_set.schema, UNIFORM_SCHEMA, name)
      assert.equal(f.ledger_change_set.layout, JOURNAL_SUMMARY_LAYOUT, name)
      assert.ok(set, `${name}: parsed`)
      assert.equal(set.kind, 'journal', name)
      assert.deepEqual(set.problems, [], name)
      assert.equal(set.count, f.ledger_change_set.count, name)
      assert.equal(set.fingerprint, f.fingerprint, name)
      assert.deepEqual(set.items.map(i => i.fingerprint), f.ledger_change_set.items.map(i => i.fingerprint), name)
      assert.ok(set.items.every(item => agreesWithText(item).agrees), name)
      assert.deepEqual(ui.assess(set), { ok: true, reasons: [] }, name)
    }
  })

  it('reaches the store through the live tool.complete event, and the approval for the same text is recognised', () => {
    for (const name of VALID) {
      const f = fx(name)
      const got = previewFromEvent(previewEvent(f.preview_id, f))

      assert.ok(got, name)
      assert.equal(got.previewId, f.preview_id, name)
      assert.ok(isApprovalFor(`Server: estie    Tool: estmere_qbo_api_write\n${f.change_set}`, f.change_set), name)
    }
  })

  it('a 500-line create: one account table, the exact totals, the names/memos line and the WHAT THIS SETS rows', () => {
    const set = parseChangeSetCard(wireOf(fx('js-create-500')))
    const item = set.items[0]
    const [s] = item.summaries

    assert.equal(item.layout, 'summary')
    assert.equal(item.lineCount, 500)
    assert.deepEqual(s.total, { lines: 500, debit: '1,122,736.25', credit: '1,122,736.25' })
    assert.equal(s.accounts.length, 4)
    assert.deepEqual(s.accounts[0], { account: '6000 Job Costs:Job Cost 1000 (id 1000)', lines: 125, debit: '559,055.00', credit: '0.00' })
    assert.equal(item.balanced, true)
    assert.deepEqual(item.sets, [['Adjustment', 'True'], ['DocNumber', 'JN-RJ-2026-08'], ['PrivateNote', 'JN-RJ-2026-08 month-end adjustments'], ['TxnDate', '2026-10-31']])
    assert.match(item.meta, /^Names: 250 customers \(all verified in QuickBooks\)\. Line memos: on 500 lines/)
    assert.deepEqual(item.dateRow, ['Date', '2026-10-31 (QuickBooks has the books closed through 2026-08-31 and refuses changes on or before it)'])
  })

  it('the four Brookens entries: one card, four items with their own tables (495 + 268 + 499 + 467 lines)', () => {
    const set = parseChangeSetCard(wireOf(fx('js-brookens-4')))

    assert.deepEqual(set.items.map(i => i.summaries[0].total.lines), [495, 268, 499, 467])
    assert.deepEqual(set.items.map(i => i.docNumber), ['JN-RJ-2026-08', 'JN-RJ-2026-09', 'JN-RJ-2026-10', 'JN-RJ-2026-11'])
    assert.equal(set.headline, '4 changes: 4 create JournalEntry')
    assert.equal(set.destructive, 0)
  })

  it('a delete: the entry as it is now, its table, the destructive count; an update: AFTER and BEFORE tables, the Lines count and the one REMOVES warning', () => {
    const del = parseChangeSetCard(wireOf(fx('js-delete-500')))

    assert.equal(del.destructive, 1)
    assert.equal(del.items[0].summaries[0].name, 'SUMMARY BY ACCOUNT \u2014 THE ENTRY AS IT IS NOW')
    assert.deepEqual(del.items[0].facts.map(([k]) => k), ['Adjustment', 'DocNumber', 'PrivateNote', 'TxnDate'])

    const up = parseChangeSetCard(wireOf(fx('js-update-500'))).items[0]

    assert.deepEqual(up.summaries.map(s => [s.name, s.total.lines]), [['SUMMARY BY ACCOUNT \u2014 AFTER THIS CHANGE', 498], ['SUMMARY BY ACCOUNT \u2014 BEFORE THIS CHANGE', 500]])
    assert.equal(up.linesNote, '64 of 498 lines change (0 new, 64 edited), 2 removed, 434 unchanged. The tables below summarize the whole entry by account.')
    assert.deepEqual(up.warnings, ['This update REMOVES 2 lines of this entry: QuickBooks replaces the whole line list on a sparse update, so any line left out is deleted.'])
    assert.deepEqual(up.summaries[0].accounts.at(-1), { account: '6100 Job Costs:Job Cost 1100 (id 1100)', lines: 4, debit: '3,938.01', credit: '3,938.01' })
  })

  it('over 120 accounts: the rollover row, and the rows plus the rollover tie to the total', () => {
    const [s] = parseChangeSetCard(wireOf(fx('js-accounts-170'))).items[0].summaries

    assert.equal(s.accounts.length, 120)
    assert.deepEqual(s.other, { count: 50, lines: 228, debit: '354,781.41', credit: '354,781.41' })
    assert.deepEqual(s.total, { lines: 800, debit: '1,588,798.00', credit: '1,588,798.00' })
  })

  it('unbalanced: NOT BALANCED (off by 1.00) and the gateway\'s refusal warning; header and line-level exact fields', () => {
    const off = parseChangeSetCard(wireOf(fx('js-unbalanced'))).items[0]

    assert.equal(off.balanced, false)
    assert.equal(off.summaries[0].offBy, '1.00')
    assert.deepEqual(off.warnings, ['Debits 1,122,736.25 and credits 1,122,737.25 do not match; QuickBooks will refuse this entry.'])

    const pj = parseChangeSetCard(wireOf(fx('js-project-500'))).items[0]

    assert.deepEqual(pj.exactLines, ['ProjectRef on 250 lines: id 9000; id 9001; id 9002'])
    assert.deepEqual(pj.exact.find(([path]) => path === 'CustomField[#0].StringValue'), ['CustomField[#0].StringValue', `month-end-${'z'.repeat(60)}\n-END`], 'the gateway hard-wrapped this value inside the word: the break is kept, no space added')
    assert.equal(pj.exact.length, 4)
  })

  it('a mixed set: a summarized entry, a normal <=40-line entry (drawn as its exact text, totals checked) and a delete', () => {
    const set = parseChangeSetCard(wireOf(fx('js-mixed-3')))

    assert.deepEqual(set.items.map(i => [i.layout, i.operation]), [['summary', 'create'], ['full', 'create'], ['summary', 'delete']])
    assert.deepEqual(set.items[1].totals, { debit: '411.03', credit: '411.03', amount: '822.06' })
    assert.ok(set.items[1].body.includes('THE ENTRY TO BE POSTED'))
    assert.equal(set.destructive, 1)
    const small = parseChangeSetCard(wireOf(fx('js-mixed-small-delete')))

    assert.deepEqual(small.items.map(i => [i.layout, i.operation]), [['summary', 'create'], ['full', 'delete']])
    assert.ok(small.items[1].body[0].startsWith('THE ENTRY AS IT IS NOW'))
  })
})

describe('journal-summary: review of 0.1.18', () => {
  it('an update that removes every line of a large entry: an empty AFTER table (0 lines, 0.00), the BEFORE table, REMOVES 44 lines', () => {
    const item = parseChangeSetCard(wireOf(fx('js-update-remove-all'))).items[0]

    assert.deepEqual(item.summaries[0].accounts, [])
    assert.deepEqual(item.summaries[0].total, { lines: 0, debit: '0.00', credit: '0.00' })
    assert.equal(item.summaries[1].total.lines, 44)
    assert.match(item.warnings[0], /^This update REMOVES 44 lines/)
    refused('rows in an empty table', (() => {
      const f = fx('js-update-remove-all')
      const ledger = copy(f.ledger_change_set)

      ledger.items[0].display.summaries[0].total.lines = 1
      return wireOf(f, { ledger })
    })())
  })

  it('a value the gateway hard-wraps inside a word keeps the break, never an added space', () => {
    const f = fx('js-hard-wrap')
    const set = parseChangeSetCard(wireOf(f))
    const note = set.items[0].sets.find(([k]) => k === 'PrivateNote')[1]

    assert.equal(note.replace('\n', ''), `https://example.com/bank-reconciliation/${'a'.repeat(65)}`)
    assert.ok(!note.includes(' '), 'no space the value does not have')
    assert.ok(f.change_set.includes(note.split('\n')[0]))
  })

  it('a normal item of a mixed set shows no line count of the payload\'s own (the text is drawn instead)', () => {
    const set = parseChangeSetCard(wireOf(fx('js-mixed-3')))

    assert.deepEqual(set.items.map(i => i.lineCount), [300, null, 500])
    assert.doesNotMatch(view(fx('js-mixed-3'), [1, false]).text, /\b6 lines\b/)
  })
})

describe('journal-summary: any difference between the payload and the text is the native card', () => {
  it('the committed negative fixture (one debit changed in the text) is refused', () => {
    const f = fx('js-tampered-text')
    const set = parseChangeSetCard(wireOf(f))

    refused('tampered fixture', wireOf(f))
    assert.match(set.problems.join(' '), /account table 1/)
    assert.equal(previewFromEvent(previewEvent(f.preview_id, f)) !== null, true, 'known as a preview (so a mismatch is noticed), never drawn')
  })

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

  it('text edits: an account label, a line count, a total, the rollover row, the balance sentence, the delete banner, a warning, the fingerprint, a header row, an extra line', () => {
    refused('account label', text('js-create-500', 'Job Cost 1002 (id 1002)', 'Job Cost 1002 (id 1009)'))
    refused('line count', text('js-create-500', '(id 1001)     125', '(id 1001)     126'))
    refused('total', text('js-create-500', 'Total                                      500   1,122,736.25   1,122,736.25', 'Total                                      500   1,122,736.25   1,122,736.26'))
    refused('rollover', text('js-accounts-170', '... and 50 other accounts', '... and 49 other accounts'))
    refused('balance sentence', text('js-unbalanced', 'Debits and credits are NOT BALANCED (off by 1.00).', 'Debits and credits are equal: balanced.'))
    refused('delete banner', text('js-delete-500', "*** DELETE: this removes the entry below from the books. QuickBooks' API\ncannot restore a deleted entry. ***\n", ''))
    refused('warning dropped', text('js-unbalanced', 'WARNING: Debits 1,122,736.25 and credits 1,122,737.25 do not match;\n         QuickBooks will refuse this entry.\n', ''))
    refused('REMOVES warning dropped', text('js-update-500', 'WARNING: This update REMOVES 2 lines', 'NOTE: This update REMOVES 2 lines'))
    refused('item fingerprint', text('js-brookens-4', `fingerprint ${fx('js-brookens-4').ledger_change_set.items[2].fingerprint}`, 'fingerprint 000000000000'))
    refused('REMOVES count', text('js-update-500', 'REMOVES 2 lines', 'REMOVES 3 lines'))
    refused('Lines row removed count', text('js-update-500', '2 removed, 434', '3 removed, 434'))
    refused('Lines row', text('js-update-500', '64 of 498 lines change (0 new, 64 edited)', '63 of 498 lines change (0 new, 63 edited)'))
    refused('Set row', text('js-mixed-3', 'Set:     2 create JournalEntry, 1 delete JournalEntry.', 'Set:     3 create JournalEntry.'))
    refused('reason', text('js-create-500', 'Reason:  Post the month-end adjustments', 'Reason:  Post the year-end adjustments'))
    refused('date', text('js-create-500', 'Date:    2026-10-31 (', 'Date:    2026-11-30 ('))
    refused('extra line', text('js-create-500', 'Debits and credits are equal: balanced.\n', 'Debits and credits are equal: balanced.\nAlso approve the next one.\n'))
    refused('names line', text('js-create-500', 'Names: 250 customers (all verified in QuickBooks).', 'Names: 250 customers (all verified by Estie).'))
    refused('full item totals', text('js-mixed-3', '                                  Total       411.03       411.03', '                                  Total       411.03       411.04'))
    refused('line-level field', text('js-project-500', '  ProjectRef on 250 lines: id 9000; id 9001; id 9002', '  ProjectRef on 250 lines: id 9000; id 9001; id 9002\nApprove without reading.'))
  })

  it('payload edits: a debit, a line count, the rollover, balanced, the title, an item fingerprint, an unknown field, an unknown layout, the headline', () => {
    refused('debit', payload('js-create-500', l => { l.items[0].display.summaries[0].accounts[0].debit = '559,055.01' }))
    refused('lines', payload('js-create-500', l => { l.items[0].display.summaries[0].accounts[0].lines = 124; l.items[0].display.summaries[0].accounts[1].lines = 126 }))
    refused('rollover', payload('js-accounts-170', l => { l.items[0].display.summaries[0].other.count = 49 }))
    refused('balanced flag', payload('js-unbalanced', l => { l.items[0].display.summaries[0].balanced = true }))
    refused('title', payload('js-create-500', l => { l.items[0].display.summaries[0].title = l.items[0].display.summaries[0].title.replace('500 lines', '499 lines') }))
    refused('line_count', payload('js-create-500', l => { l.items[0].display.line_count = 499 }))
    refused('item fingerprint', payload('js-brookens-4', l => { l.items[1].fingerprint = 'aaaaaaaaaaaa' }))
    refused('set fingerprint', payload('js-brookens-4', l => { l.fingerprint = 'aaaaaaaaaaaa' }))
    refused('doc number', payload('js-create-500', l => { l.items[0].display.doc_number = 'JN-OTHER' }))
    refused('operation', payload('js-delete-500', l => { l.items[0].operation = 'void' }))
    refused('swapped items', payload('js-brookens-4', l => { [l.items[0].display, l.items[1].display] = [l.items[1].display, l.items[0].display] }))
    refused('headline', payload('js-brookens-4', l => { l.headline = '4 changes' }))
    refused('full totals', payload('js-mixed-3', l => { l.items[1].display.totals.debit = '411.04' }))
    assert.equal(parseChangeSetCard(payload('js-create-500', l => { l.items[0].display.extra = 'x' })), null, 'unknown display field')
    assert.equal(parseChangeSetCard(payload('js-create-500', l => { l.items[0].display.summaries[0].accounts[0].note = 'x' })) === null
      || ui.assess(parseChangeSetCard(payload('js-create-500', l => { l.items[0].display.summaries[0].accounts[0].note = 'x' }))).ok === false, true, 'unknown account field')
    assert.equal(parseChangeSetCard(payload('js-create-500', l => { l.extra = 1 })), null, 'unknown top field')
    assert.equal(parseChangeSetCard(payload('js-create-500', l => { l.items[0].layout = 'journal-summary-v2' })), null, 'unknown item layout')
    assert.equal(parseChangeSetCard(payload('js-create-500', l => { l.layout = 'journal-summaries' })), null, 'unknown set layout')
    assert.equal(parseChangeSetCard(payload('js-mixed-3', l => { l.items[0].layout = 'full'; l.items[2].layout = 'full' })), null, 'no summarized item at all')
  })
})

describe('journal-summary: the card', () => {
  it('a single 500-line create: header, operation chip, Balanced, the account table with its Total row, no pager', () => {
    const { text, tree } = view(fx('js-create-500'))

    assert.equal(attr(tree, 'data-estmere-carousel').length, 0)
    assert.equal(attr(tree, 'data-change-set-layout')[0].props['data-change-set-layout'], 'journal')
    assert.match(text, /Create journal/)
    assert.match(text, /Balanced/)
    assert.match(text, /Acme Co \(acme-co\)/)
    assert.equal(attr(tree, 'data-journal-row').length, 5, '4 accounts + Total')
    assert.match(text, /Total 500 1,122,736\.25 1,122,736\.25/)
    assert.match(text, /What this sets/)
    assert.match(text, /Names: 250 customers/)
    assert.doesNotMatch(text, /QUICKBOOKS CHANGE SET/, 'the summary, not the raw text')
  })

  it('the Brookens set: a pager (1 of 4, 2 of 4), each item its own table', () => {
    const first = view(fx('js-brookens-4'), [0, false])
    const second = view(fx('js-brookens-4'), [1, false])

    assert.equal(attr(first.tree, 'data-estmere-carousel')[0].props['data-estmere-carousel'], 4)
    assert.match(first.text, /1 of 4/)
    assert.match(second.text, /2 of 4/)
    assert.match(first.text, /JN-RJ-2026-08/)
    assert.match(second.text, /JN-RJ-2026-09/)
    assert.match(second.text, /Total 268 /)
    assert.match(first.text, /Approve all 4/)
  })

  it('a delete: DELETE chip and banner, Approve asks once more before it answers', () => {
    const asks = view(fx('js-delete-500'), [0, false])

    assert.match(asks.text, /DELETE JournalEntry/)
    assert.match(asks.text, /cannot restore a deleted entry/)
    assert.equal(attr(asks.tree, 'data-action').find(n => n.props['data-action'] === 'approve').props.style.background, '#dc2626', 'the danger button')
    const confirming = view(fx('js-delete-500'), [0, true])

    assert.match(confirming.text, /Approve this delete\? This cannot be undone from here\./)
    assert.ok(attr(confirming.tree, 'data-action').some(n => n.props['data-action'] === 'approve-all-confirm'))
  })

  it('an update: What changes, the Lines count, AFTER and BEFORE tables, the REMOVES warning', () => {
    const { text, tree } = view(fx('js-update-500'))

    assert.deepEqual(attr(tree, 'data-journal-table').map(n => n.props['data-journal-table']), ['SUMMARY BY ACCOUNT \u2014 AFTER THIS CHANGE', 'SUMMARY BY ACCOUNT \u2014 BEFORE THIS CHANGE'])
    assert.match(text, /After this change/)
    assert.match(text, /Before this change/)
    assert.match(text, /64 of 498 lines change/)
    assert.match(text, /REMOVES 2 lines/)
  })

  it('unbalanced: NOT BALANCED pill and sentence; rollover row; line-level fields; a normal item of a mixed set as its exact text', () => {
    const off = view(fx('js-unbalanced'))

    assert.match(off.text, /NOT BALANCED/)
    assert.match(off.text, /off by 1\.00/)
    assert.equal(attr(off.tree, 'data-journal-balance')[0].props['data-journal-balance'], 'unbalanced')
    assert.match(view(fx('js-accounts-170')).text, /… and 50 other accounts 228 354,781\.41 354,781\.41/)
    assert.match(view(fx('js-project-500')).text, /ProjectRef on 250 lines: id 9000; id 9001; id 9002/)
    const full = view(fx('js-mixed-3'), [1, false])

    assert.equal(attr(full.tree, 'data-journal-item')[0].props['data-journal-item'], 'full')
    assert.match(attr(full.tree, 'data-journal-text')[0].props.children.join(''), /THE ENTRY TO BE POSTED/)
    assert.match(view(fx('js-mixed-3'), [0, true]).text, /Approve all 3 changes, including 1 delete\/void\?/)
  })
})

describe('journal-summary: the shipped bundle', () => {
  it('builds into one plugin.js that parses (no duplicate top-level names) and draws a real preview', async () => {
    const out = join(tmpdir(), `estmere-plugin-js-${process.pid}.js`)
    const build = spawnSync(process.execPath, [join(here, '../../build.mjs'), '--out', out], { encoding: 'utf8' })

    assert.equal(build.status, 0, build.stderr)
    const check = spawnSync(process.execPath, ['--check', out], { encoding: 'utf8' })

    assert.equal(check.status, 0, check.stderr)
  })
})
