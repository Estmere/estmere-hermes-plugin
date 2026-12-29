// The Ledger-style change-set card, drawn inline in the chat: one change, or a set of up to 25 as a carousel (1 of N). A set has ONE native approval, so one decision covers the whole set.
// Plain createElement (a Desktop plugin is one ESM file with no JSX), inline styles and the app's own theme variables, so it reads in light and dark.
// It draws what the Estie gateway returned (see store.js); the buttons answer the NATIVE approval through the store, never anything of their own.
import { createElement as h, useEffect, useState, useSyncExternalStore } from 'react'

import { agreesWithText, isPreviewId, moneyText, parseChangeSetCard, RECORD_ROWS_LAYOUT } from './model.js'

// -- look: the approved Ledger look, with the app's own theme variables -----------------------------------------------------
const mono = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
const muted = { color: 'var(--ui-text-tertiary)' }

function useDark() {
  const read = () => typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
  const [dark, setDark] = useState(read)

  useEffect(() => {
    const watch = new MutationObserver(() => setDark(read()))

    watch.observe(document.documentElement, { attributeFilter: ['class'], attributes: true })

    return () => watch.disconnect()
  }, [])

  return dark
}

const palette = dark => ({
  add: dark ? 'rgba(16,185,129,0.30)' : 'rgba(16,185,129,0.20)',
  remove: dark ? 'rgba(239,68,68,0.32)' : 'rgba(239,68,68,0.18)',
  green: dark ? '#34d399' : '#047857',
  red: dark ? '#fca5a5' : '#b91c1c',
  amber: dark ? '#fcd34d' : '#92400e',
  accent: dark ? '#93c5fd' : '#1d4ed8'
})

const money = value => (value === null ? '' : value.toLocaleString('en-US', { currency: 'USD', style: 'currency' }))
const fmtCents = value => money(value / 100)
// `/3` cards print amounts exactly as the gateway's text does (no currency sign: a transaction may not be in dollars)
const lineMoney = (card, value) => (value === null ? '' : card.strict ? moneyText(Math.round(value * 100)) : money(value))
const totalMoney = (card, cents) => (card.strict ? moneyText(cents) : fmtCents(cents))

const cell = { borderBottom: '1px solid var(--ui-stroke-tertiary)', padding: '5px 10px', verticalAlign: 'top' }
const head = { ...cell, ...muted, borderBottom: '1px solid var(--ui-stroke-secondary)', fontSize: '0.6875rem', fontWeight: 500, textAlign: 'left', whiteSpace: 'nowrap' }
// The exact-field rows (raw paths like `Line[#0].SalesItemLineDetail.ItemRef`) sit in a closed <details> (RJ, Dec 24: the structured top is what he reads),
// the way the Double card folds its `Exact call (ids)`. Opening it shows the same rows as before; nothing the card checks, vouches or answers changes.
const ExactFold = ({ count, children }) =>
  h(
    'details',
    { 'data-exact-fields': String(count), style: { minWidth: 0 } },
    h('summary', { style: { ...muted, cursor: 'pointer', fontSize: '0.6875rem' } }, `Exact fields (${count})`),
    h('div', { style: { display: 'grid', gap: 4, marginTop: 4, minWidth: 0 } }, children)
  )
// Rows that say what the entry or a line points at stay open above the fold: on a deposit (or a $0 deposit / payout) the lines table prints '-' and only
// `Line[#n].LinkedTxn[#m].*` and `Line[#n].DepositLineDetail.Entity.*` name what a line links to (Brookens replay, Dec 24). Customer / project refs, and any
// header-level `...Ref` (deposit-to account, vendor, ...), appear only in these rows on the card, so they stay open too. Order within each group is kept.
// Review of c141258 (P1-1): inside the exact section also any `...Ref` (an account, item, vendor, bank account), any amount (`Amount`, `TotalAmt`,
// `CashBack.Amount`, ...) and `Active` stay open: each can be the change itself. Quantities, prices, ids and the like fold.
export const linksTo = path => /LinkedTxn|\.Entity\./.test(path) || /(^|[.\]])[A-Za-z]*Ref(\.|$)/.test(path) || /(^|[.\]])[A-Za-z]*(Amount|Amt)$/.test(path) || /(^|\.)Active$/.test(path)
// `foldable(row)`: only rows read from the ALSO ... (exact fields) section may fold (the item card tags them; every journal-card exact row is one)
// RJ, Dec 26: "Recorded total" (QuickBooks recomputes it) and, on a delete or void, the field list of the entry already drawn above are noise on the card.
// They stay in the gateway's text (folded under "Exact text" on a journal card) and in the review files; only the drawing leaves them out.
const RECORDED = /^Recorded total\b/
const shownFields = card => (isDestructive(card) ? [] : card.fields.filter(f => !RECORDED.test(f.path)))
const splitExact = (rows, pathOf, foldable = () => true) => [rows.filter(r => !foldable(r) || linksTo(pathOf(r))), rows.filter(r => foldable(r) && !linksTo(pathOf(r)))]
const num = { ...cell, fontVariantNumeric: 'tabular-nums', textAlign: 'right', whiteSpace: 'nowrap' }

function Pill({ children, tone, c }) {
  const colour = tone === 'danger' ? c.red : tone === 'success' ? c.green : c.amber

  return h(
    'span',
    {
      style: {
        background: `color-mix(in srgb, ${colour} 16%, transparent)`,
        borderRadius: 3,
        color: colour,
        fontSize: '0.65rem',
        fontWeight: 600,
        lineHeight: 1,
        padding: '3px 6px',
        whiteSpace: 'nowrap'
      }
    },
    children
  )
}

function Field({ label, children }) {
  return h(
    'div',
    { 'data-change-set-field': label.toLowerCase(), style: { alignItems: 'baseline', display: 'grid', gap: 8, gridTemplateColumns: '92px minmax(0, 1fr)' } },
    h('div', { style: { ...muted, fontSize: '0.6875rem', whiteSpace: 'nowrap' } }, label),
    h('div', { style: { minWidth: 0, overflowWrap: 'anywhere' } }, children)
  )
}

function Banner({ children, c, tone = 'danger' }) {
  const colour = tone === 'danger' ? c.red : c.amber

  return h(
    'div',
    {
      'data-change-set-banner': tone,
      role: 'alert',
      style: { background: `color-mix(in srgb, ${colour} 16%, transparent)`, borderRadius: 3, color: colour, fontWeight: 500, padding: '6px 8px' }
    },
    children
  )
}

function Lines({ card, lines, name, title, totals, c }) {
  const ground = mark => (mark === 'add' ? c.add : mark === 'remove' ? c.remove : 'transparent')
  const debit = card.balance ? card.balance.debit : 0
  const credit = card.balance ? card.balance.credit : 0

  return h(
    'div',
    { 'data-change-set-lines': name, style: { display: 'grid', gap: 4, maxWidth: '100%', minWidth: 0 } },
    h('div', { style: { ...muted, fontSize: '0.6875rem' } }, title),
    lines.length || (totals && card.strict && card.wholeTotals && (card.lineCount > 0 || card.beforeLines.length > 0))
      ? h(
          'div',
          { style: { margin: 0, overflowX: 'auto' } },
          h(
            'table',
            { style: { borderCollapse: 'collapse', fontSize: '0.75rem', margin: 0, width: '100%' } },
            h(
              'thead',
              null,
              h(
                'tr',
                null,
                h('th', { style: head }, 'Account'),
                card.hasSides ? [h('th', { key: 'd', style: { ...head, textAlign: 'right' } }, 'Debit'), h('th', { key: 'c', style: { ...head, textAlign: 'right' } }, 'Credit')] : h('th', { style: { ...head, textAlign: 'right' } }, 'Amount'),
                h('th', { style: head }, 'Note')
              )
            ),
            h(
              'tbody',
              null,
              lines.map((line, index) =>
                h(
                  'tr',
                  { 'data-change-set-line': line.mark || 'same', key: index, style: { background: ground(line.mark) } },
                  h(
                    'td',
                    { style: cell },
                    line.no ? h('span', { 'data-change-set-line-no': line.no, style: { ...muted, marginRight: 6 } }, `#${line.no}`) : null,
                    card.strict ? line.rawAccount || line.linked || '-' : line.account,
                    line.entity ? h('span', { style: { ...muted, marginLeft: 6 } }, `· ${line.entity}`) : null,
                    line.klass ? h('span', { style: { ...muted, marginLeft: 6 } }, `· class ${line.klass}`) : null
                  ),
                  card.hasSides
                    ? [h('td', { key: 'd', style: num }, line.side === 'debit' ? lineMoney(card, line.amount) : ''), h('td', { key: 'c', style: num }, line.side === 'debit' ? '' : lineMoney(card, line.amount))]
                    : h('td', { style: num }, lineMoney(card, line.amount)),
                  h('td', { style: { ...cell, ...muted } }, line.note)
                )
              ),
              totals && card.unchanged > 0
                ? h(
                    'tr',
                    { 'data-change-set-unchanged': card.unchanged },
                    h('td', { colSpan: card.hasSides ? 4 : 3, style: { ...cell, ...muted, fontStyle: 'italic' } },
                      `${card.unchanged} other line${card.unchanged === 1 ? '' : 's'} of this entry ${card.unchanged === 1 ? 'is' : 'are'} unchanged (not shown); the totals are for the whole entry.`)
                  )
                : null,
              totals && card.balance
                ? h(
                    'tr',
                    { 'data-change-set-total': card.wholeTotals ? 'entry' : '', style: { fontWeight: 600 } },
                    h('td', { style: cell }, card.unchanged > 0 ? `Total (all ${card.lineCount} lines)` : 'Total'),
                    h('td', { style: num }, totalMoney(card, debit)),
                    h('td', { style: num }, totalMoney(card, credit)),
                    h(
                      'td',
                      { style: cell },
                      debit === credit
                        ? h('span', { 'data-change-set-balance': 'balanced', style: { color: c.green } }, 'Balanced')
                        : h('span', { 'data-change-set-balance': 'out', style: { color: c.red } }, `Out of balance by ${totalMoney(card, Math.abs(debit - credit))}`)
                    )
                  )
                : null,
              totals && card.strict && !card.hasSides && card.wholeTotals && (card.lineCount > 0 || card.beforeLines.length > 0)
                ? h(
                    'tr',
                    { 'data-change-set-total': 'sum', style: { fontWeight: 600 } },
                    h('td', { style: cell }, card.totalsLabel === 'Payment amount' ? 'Payment amount (the lines are not added up)' : card.totalsLabel === 'Sum of the amounts applied' ? 'Sum of the amounts applied (not the payment amount)'
                      : card.unchanged > 0 ? `Sum of all ${card.lineCount} lines` : 'Sum of the lines'),
                    h('td', { style: num }, totalMoney(card, card.wholeTotals.amount)),
                    h('td', { style: { ...cell, ...muted } }, card.totalsLabel === 'Payment amount' ? 'charges paid and credits used are applications, not cash' : card.totalsLabel === 'Sum of the amounts applied' ? 'charges paid and credits used: not cash' : 'QuickBooks works out the transaction total')
                  )
                : null
            )
          )
        )
      : h('div', { style: muted }, 'No lines were recorded for this entry.')
  )
}

function Fields({ card, c, fields = card.fields, attr = '' }) {
  const update = card.operation === 'update'

  return h(
    'div',
    { 'data-change-set-fields': attr, style: { display: 'grid', gap: 4, minWidth: 0 } },
    h('div', { style: { ...muted, fontSize: '0.6875rem' } }, update ? 'Also changes (exact fields, before → after)' : isDestructive(card) ? 'Also in the entry' : 'Also sets (exact fields)'),
    h(
      'div',
      { style: { margin: 0, overflowX: 'auto' } },
      h(
        'table',
        { style: { borderCollapse: 'collapse', fontSize: '0.75rem', margin: 0, width: '100%' } },
        h('thead', null, h('tr', null, h('th', { style: head }, 'Field'), update ? h('th', { style: head }, 'Before') : null, h('th', { style: head }, update ? 'After' : 'Value'))),
        h(
          'tbody',
          null,
          fields.map(field =>
            h(
              'tr',
              { key: field.path },
              h('td', { style: { ...cell, fontFamily: mono, fontSize: '0.6875rem', overflowWrap: 'anywhere' } }, field.path),
              update ? h('td', { style: { ...cell, background: field.was && field.was !== field.now ? c.remove : 'transparent' } }, field.was || '(none)') : null,
              h('td', { style: { ...cell, background: update && field.was !== field.now ? c.add : 'transparent' } }, field.now || '(none)')
            )
          )
        )
      )
    ),
    null
  )
}

const afterTitle = (card, drawn) => {
  if (!card.strict || (!card.unchanged && drawn.lines.length)) return 'Proposed entry'
  if (card.lineCount === 0) return drawn.beforeLines.length ? 'No lines after this edit (it removes every line)' : 'This entry has no lines'
  if (drawn.lines.length) return `Lines this edit changes, as they will be (${drawn.lines.length} of ${card.lineCount})`
  return drawn.beforeLines.length ? `This edit only removes lines (${card.lineCount} lines stay, unchanged)` : `No line changes (${card.lineCount} lines unchanged)`
}

const OPERATION = {
  create: card => [card.entity === 'JournalEntry' ? 'Create journal' : `Create ${card.entity}`, 'success'],
  update: card => [card.entity === 'JournalEntry' ? 'Edit journal' : `Edit ${card.entity}`, 'warn'],
  delete: card => [`DELETE ${card.entity}`, 'danger'],
  void: card => [`VOID ${card.entity}`, 'danger']
}


// -- one item's body ---------------------------------------------------------------------------------------------------------
const cards = new WeakMap()
export const cardOf = wire => {
  if (!wire) return null
  if (!cards.has(wire)) cards.set(wire, parseChangeSetCard(wire))
  return cards.get(wire)
}

const isDestructive = card => card.operation === 'delete' || card.operation === 'void'

function ItemBody({ card, c, set }) {
  const fingerprint = set.fingerprint
  const destructive = isDestructive(card)
  const edit = card.operation === 'update'
  const [label, tone] = OPERATION[card.operation](card)
  const change = (card.head.find(([k]) => k === 'Change') || [])[1]
  const dateRow = card.head.find(([k]) => k === 'Date' || k === 'Books')
  const other = card.head.filter(([k]) => !['Client', 'Company', 'Change', 'Date', 'Books', 'Set'].includes(k))
  // The card is only drawn when assess() found the drawing and the gateway's text in agreement, so the colour is always trusted here.
  const trusted = true
  const drawn = card

  return h(
    'div',
    { 'data-change-set-body': '', 'data-change-set-operation': card.operation, style: { display: 'grid', gap: 6, padding: '10px' } },
    h(
      'div',
      { style: { alignItems: 'baseline', display: 'flex', flexWrap: 'wrap', fontSize: '0.875rem', gap: 8 } },
      h(Pill, { c, tone }, label),
      card.date ? h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, card.date) : h('span', { style: muted }, 'no date'),
      card.strict && !card.memo ? null : h('span', { style: muted }, '·'),
      card.strict && !card.memo ? null : card.memo ? h('span', { style: { fontWeight: 600 } }, card.memo) : h('span', { style: muted }, 'no memo')
    ),
    destructive
      ? h(Banner, { c }, card.operation === 'delete' ? 'This entry will be deleted from QuickBooks. The lines below are what is removed.' : 'This transaction will be voided in QuickBooks. The lines below are what is voided.')
      : null,
    card.alert ? h(Banner, { c }, card.alert) : null,
    card.warnings.map((warning, index) => h(Banner, { c, key: index }, warning)),
    h(Field, { label: 'Transaction' }, edit || destructive ? `${change || `${card.entity} ${card.txnId || '?'}`} · ${edit ? 'this edits it' : card.operation === 'delete' ? 'this deletes it' : 'this voids it'} in QuickBooks` : 'New: created in QuickBooks when this is approved'),
    dateRow && !card.alert ? h(Field, { label: dateRow[0] }, dateRow[1]) : null,
    other.map(([k, v]) => h(Field, { key: k, label: k }, v)),
    card.was
      ? h(
          Field,
          { label: 'Header' },
          h('span', { style: { background: trusted ? c.remove : 'transparent', borderRadius: 3, padding: '0 4px' } }, card.was.text),
          h('span', { style: { ...muted, padding: '0 6px' } }, '→'),
          h('span', { style: { background: trusted ? c.add : 'transparent', borderRadius: 3, padding: '0 4px' } }, card.now.text)
        )
      : null,
    h(Lines, { c, card: drawn, lines: drawn.lines, name: 'after', title: destructive ? 'Entry that will be removed (as it is now)' : edit ? afterTitle(card, drawn) : 'Entry to create', totals: card.hasSides || card.strict }),
    edit && drawn.beforeLines.length ? h(Lines, { c, card: drawn, lines: drawn.beforeLines, name: 'before', title: 'Lines this edit changes or removes (as they are now)', totals: false }) : null,
    ...(() => {
      const [open, folded] = splitExact(shownFields(card), f => f.path, f => f.exact === true)

      return [
        open.length ? h(Fields, { c, card, fields: open, attr: 'open', key: 'exact-open' }) : null,
        folded.length ? h(ExactFold, { count: folded.length, key: 'exact-fold' }, h(Fields, { c, card, fields: folded, attr: 'folded' })) : null
      ]
    })(),
    h(Field, { label: 'Why' }, card.why || h('span', { style: muted }, 'no reason recorded')),
    h(
      'div',
      { 'data-change-set-fingerprint': fingerprint, style: { alignItems: 'baseline', borderTop: '1px solid var(--ui-stroke-tertiary)', display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 6 } },
      h('span', { style: { ...muted, fontSize: '0.6875rem' } }, set.count > 1 ? 'Set fingerprint' : 'Fingerprint'),
      h('span', { style: { fontFamily: mono, fontWeight: 600 } }, fingerprint || '(none in the text)'),
      set.count > 1 ? h('span', { style: { ...muted, fontSize: '0.6875rem' } }, `· this change ${card.fingerprint || '-'}`) : null
    )
  )
}

// -- a compact set (`/4`): the change once, one row per entry ------------------------------------------------------------------
function UniformBody({ set, c }) {
  const u = set.uniform
  const dateRow = set.head.find(([k]) => k === 'Books')
  const withWhy = set.items.some(row => row.why)

  return h(
    'div',
    { 'data-change-set-body': '', 'data-change-set-layout': 'uniform', style: { display: 'grid', gap: 6, padding: '10px' } },
    h(
      'div',
      { style: { alignItems: 'baseline', display: 'flex', flexWrap: 'wrap', fontSize: '0.875rem', gap: 8 } },
      h(Pill, { c, tone: 'warn' }, `Edit ${set.count} ${u.entity}s`),
      h('span', { style: { fontWeight: 600 } }, 'The same change on every entry')
    ),
    h(
      Field,
      { label: 'Change' },
      h('span', { 'data-change-set-from': u.fromId, style: { background: c.remove, borderRadius: 3, padding: '0 4px' } }, u.from),
      h('span', { style: { ...muted, padding: '0 6px' } }, '→'),
      h('span', { 'data-change-set-to': u.toId, style: { background: c.add, borderRadius: 3, padding: '0 4px' } }, u.to),
      h('div', { style: { ...muted, fontSize: '0.75rem' } }, `Line account, on all ${set.count} entries. Nothing else on these entries changes.${u.currency ? ` Amounts are in ${u.currency}.` : ''}`)
    ),
    dateRow ? h(Field, { label: dateRow[0] }, dateRow[1]) : null,
    h(Field, { label: 'Why' }, u.reason || h('span', { style: muted }, 'each entry has its own reason (below)')),
    h(
      'div',
      { style: { margin: 0, overflowX: 'auto' } },
      h(
        'table',
        { 'data-change-set-rows': set.count, style: { borderCollapse: 'collapse', fontSize: '0.75rem', margin: 0, width: '100%' } },
        h(
          'thead',
          null,
          h('tr', null, ...['#', 'Date', 'Entry', 'Name', 'Lines', 'Customer / project'].map(label => h('th', { key: label, style: head }, label)), h('th', { style: { ...head, textAlign: 'right' } }, 'Moved'))
        ),
        h(
          'tbody',
          null,
          set.items.map(row =>
            h(
              'tr',
              { 'data-change-set-row': row.position, key: row.position },
              h('td', { style: { ...cell, ...muted } }, String(row.position), h('div', { 'data-change-set-row-fingerprint': row.fingerprint, style: { fontFamily: mono, fontSize: '0.625rem' } }, row.fingerprint)),
              h('td', { style: { ...cell, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } }, row.date || '-'),
              h('td', { style: cell }, `${u.entity} ${row.txnId}`, row.docNumber ? h('span', { style: muted }, ` (${row.docNumber})`) : null,
                withWhy && row.why ? h('div', { style: { ...muted, fontSize: '0.6875rem' } }, row.why) : null),
              h('td', { style: cell }, row.party || h('span', { style: muted }, '-')),
              h('td', { style: { ...cell, whiteSpace: 'nowrap' } }, row.lineNos.join(', ')),
              h('td', { style: { ...cell, ...muted } }, row.customers.join(', ') || '-', row.projects.length ? h('div', { style: { fontSize: '0.6875rem' } }, `project ${row.projects.join(', ')}`) : null),
              h('td', { style: num }, row.amount)
            )
          ),
          h(
            'tr',
            { 'data-change-set-total': 'moved', style: { fontWeight: 600 } },
            h('td', { colSpan: 6, style: cell }, `Total moved, ${set.count} entries`),
            h('td', { style: num }, u.currency ? `${u.total} ${u.currency}` : u.total)
          )
        )
      )
    ),
    h(
      'div',
      { 'data-change-set-fingerprint': set.fingerprint, style: { alignItems: 'baseline', borderTop: '1px solid var(--ui-stroke-tertiary)', display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 6 } },
      h('span', { style: { ...muted, fontSize: '0.6875rem' } }, 'Set fingerprint'),
      h('span', { style: { fontFamily: mono, fontWeight: 600 } }, set.fingerprint),
      h('span', { style: { ...muted, fontSize: '0.6875rem' } }, '· each row carries its own')
    )
  )
}

// -- payments applied to open invoices (`/4`, apply-payments): the change once, a row per payment and per invoice it pays -------------
function ApplyBody({ set, c }) {
  const a = set.apply
  const dateRow = set.head.find(([k]) => k === 'Books')
  const withWhy = set.items.some(row => row.why)

  return h(
    'div',
    { 'data-change-set-body': '', 'data-change-set-layout': 'apply', style: { display: 'grid', gap: 6, padding: '10px' } },
    h(
      'div',
      { style: { alignItems: 'baseline', display: 'flex', flexWrap: 'wrap', fontSize: '0.875rem', gap: 8 } },
      h(Pill, { c, tone: 'warn' }, `Apply ${set.count} payments`),
      h('span', { style: { fontWeight: 600 } }, a.journals ? 'Apply payments to open invoices and journal entries' : 'Apply payments to open invoices')
    ),
    h('div', { style: { ...muted, fontSize: '0.75rem' } }, a.journals
      ? `Each payment is applied to the invoices and journal entries under it. Nothing else on these payments changes (amount, customer, date, deposit account and earlier applications stay as they are). A journal entry's open amount is its open balance for the payment's customer on QuickBooks' A/R aging detail report today.${a.currency ? ` Amounts are in ${a.currency}.` : ''}`
      : `Each payment is applied to the invoices under it. Nothing else on these payments changes (amount, customer, date, deposit account and earlier applications stay as they are).${a.currency ? ` Amounts are in ${a.currency}.` : ''}`),
    dateRow ? h(Field, { label: dateRow[0] }, dateRow[1]) : null,
    h(Field, { label: 'Why' }, a.reason || h('span', { style: muted }, 'each payment has its own reason (below)')),
    h(
      'div',
      { style: { margin: 0, overflowX: 'auto' } },
      h(
        'table',
        { 'data-change-set-rows': set.count, style: { borderCollapse: 'collapse', fontSize: '0.75rem', margin: 0, width: '100%' } },
        h(
          'thead',
          null,
          h('tr', null, ...['#', 'Date', a.journals ? 'Payment / invoice or journal entry' : 'Payment / invoice'].map(label => h('th', { key: label, style: head }, label)),
            ...['Open before', 'Applied', 'Open after'].map(label => h('th', { key: label, style: { ...head, textAlign: 'right' } }, label)))
        ),
        h(
          'tbody',
          null,
          set.items.flatMap(row => [
            h(
              'tr',
              { 'data-change-set-row': row.position, key: `p${row.position}`, style: { borderTop: '1px solid var(--ui-stroke-tertiary)' } },
              h('td', { style: { ...cell, ...muted } }, String(row.position), h('div', { 'data-change-set-row-fingerprint': row.fingerprint, style: { fontFamily: mono, fontSize: '0.625rem' } }, row.fingerprint)),
              h('td', { style: { ...cell, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } }, row.date || '-'),
              h('td', { style: { ...cell, fontWeight: 600 } }, `Payment ${row.txnId}`, row.ref ? h('span', { style: muted }, ` (ref ${row.ref})`) : null, ` · ${row.customer}`,
                withWhy && row.why ? h('div', { style: { ...muted, fontSize: '0.6875rem', fontWeight: 400 } }, row.why) : null),
              h('td', { colSpan: 3, 'data-change-set-unapplied': row.unappliedAfter, style: { ...num, ...muted } }, `unapplied left ${row.unappliedAfter}`)
            ),
            ...row.applications.map(app =>
              h(
                'tr',
                { 'data-change-set-application': `${row.position}:${app.txnType === 'JournalEntry' ? 'je' : ''}${app.invoiceId}`, key: `p${row.position}${app.txnType}${app.invoiceId}` },
                h('td', { style: cell }),
                h('td', { style: { ...cell, ...muted, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } }, app.date || '-'),
                h('td', { style: cell }, app.txnType === 'JournalEntry' ? h('span', { 'data-change-set-journal': '', style: muted }, 'Journal entry ') : null,
                  app.docNumber ? `${app.docNumber} ` : '', h('span', { style: muted }, `Id ${app.invoiceId}`),
                  app.openAfter === '0.00' ? h('span', { 'data-change-set-closed': '', style: { color: c.green, fontWeight: 600, marginLeft: 6 } }, app.txnType === 'JournalEntry' ? 'customer share paid in full' : 'paid in full') : null),
                h('td', { style: num }, app.openBefore),
                h('td', { style: { ...num, fontWeight: 600 } }, app.applied),
                h('td', { style: num }, app.openAfter)
              )
            )
          ]),
          h(
            'tr',
            { 'data-change-set-total': 'applied', style: { borderTop: '1px solid var(--ui-stroke-secondary)', fontWeight: 600 } },
            h('td', { colSpan: 4, style: cell }, `Total applied, ${set.count} payments`),
            h('td', { style: num }, a.currency ? `${a.total} ${a.currency}` : a.total),
            h('td', { style: cell })
          )
        )
      )
    ),
    h('div', { 'data-change-set-summary': '', style: { fontSize: '0.75rem' } }, a.journals ? `Invoices and customer shares of journal entries paid in full: ${a.closed} of ${a.invoices}. Unapplied left on these payments: ${a.unappliedLeft}.` : `Invoices closed in full: ${a.closed} of ${a.invoices}. Unapplied left on these payments: ${a.unappliedLeft}.`),
    h(
      'div',
      { 'data-change-set-fingerprint': set.fingerprint, style: { alignItems: 'baseline', borderTop: '1px solid var(--ui-stroke-tertiary)', display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 6 } },
      h('span', { style: { ...muted, fontSize: '0.6875rem' } }, 'Set fingerprint'),
      h('span', { style: { fontFamily: mono, fontWeight: 600 } }, set.fingerprint),
      h('span', { style: { ...muted, fontSize: '0.6875rem' } }, '· each payment carries its own')
    )
  )
}

// -- lines linked to a customer/job (`/4`, link-customer): a row per entry, customer before -> after ------------------------------
function LinkBody({ set, c }) {
  const k = set.link
  const dateRow = set.head.find(([key]) => key === 'Books')
  const withWhy = set.items.some(row => row.why)

  return h(
    'div',
    { 'data-change-set-body': '', 'data-change-set-layout': 'link', style: { display: 'grid', gap: 6, padding: '10px' } },
    h(
      'div',
      { style: { alignItems: 'baseline', display: 'flex', flexWrap: 'wrap', fontSize: '0.875rem', gap: 8 } },
      h(Pill, { c, tone: 'warn' }, `Edit ${set.count} ${k.entity}s`),
      h('span', { style: { fontWeight: 600 } }, 'Link lines to a customer/job')
    ),
    h('div', { style: { ...muted, fontSize: '0.75rem' } }, `Only the customer on the lines named is set or changed. Nothing else on these entries changes; each line keeps the billable status shown.${k.currency ? ` Amounts are in ${k.currency}.` : ''}`),
    dateRow ? h(Field, { label: dateRow[0] }, dateRow[1]) : null,
    h(Field, { label: 'Why' }, k.reason || h('span', { style: muted }, 'each entry has its own reason (below)')),
    h(
      'div',
      { style: { margin: 0, overflowX: 'auto' } },
      h(
        'table',
        { 'data-change-set-rows': set.count, style: { borderCollapse: 'collapse', fontSize: '0.75rem', margin: 0, width: '100%' } },
        h(
          'thead',
          null,
          h('tr', null, ...['#', 'Date', 'Entry', 'Vendor', 'Customer before → after'].map(label => h('th', { key: label, style: head }, label)), h('th', { style: { ...head, textAlign: 'right' } }, 'Linked'))
        ),
        h(
          'tbody',
          null,
          set.items.map(row =>
            h(
              'tr',
              { 'data-change-set-row': row.position, key: row.position },
              h('td', { style: { ...cell, ...muted } }, String(row.position), h('div', { 'data-change-set-row-fingerprint': row.fingerprint, style: { fontFamily: mono, fontSize: '0.625rem' } }, row.fingerprint)),
              h('td', { style: { ...cell, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } }, row.date || '-'),
              h('td', { style: cell }, `${k.entity} ${row.txnId}`, row.docNumber ? h('span', { style: muted }, ` (${row.docNumber})`) : null,
                withWhy && row.why ? h('div', { style: { ...muted, fontSize: '0.6875rem' } }, row.why) : null),
              h('td', { style: cell }, row.party || h('span', { style: muted }, '-')),
              h('td', { style: cell }, ...row.moves.map((move, i) =>
                h('div', { 'data-change-set-move': `${row.position}:${move.lineNos.join(',')}`, key: i },
                  h('span', { style: muted }, `${move.lineNos.length === 1 ? 'line' : 'lines'} ${move.lineNos.join(', ')}: `),
                  h('span', { style: { background: c.remove, borderRadius: 3, padding: '0 3px' } }, move.from),
                  h('span', { style: { ...muted, padding: '0 4px' } }, '→'),
                  h('span', { style: { background: c.add, borderRadius: 3, padding: '0 3px' } }, move.to),
                  h('div', { style: { ...muted, fontSize: '0.6875rem' } }, `billable status stays ${move.billable}`)))),
              h('td', { style: num }, row.amount)
            )
          ),
          h(
            'tr',
            { 'data-change-set-total': 'linked', style: { fontWeight: 600 } },
            h('td', { colSpan: 5, style: cell }, `Total linked, ${set.count} entries`),
            h('td', { style: num }, k.currency ? `${k.total} ${k.currency}` : k.total)
          )
        )
      )
    ),
    h(
      'div',
      { 'data-change-set-fingerprint': set.fingerprint, style: { alignItems: 'baseline', borderTop: '1px solid var(--ui-stroke-tertiary)', display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 6 } },
      h('span', { style: { ...muted, fontSize: '0.6875rem' } }, 'Set fingerprint'),
      h('span', { style: { fontFamily: mono, fontWeight: 600 } }, set.fingerprint),
      h('span', { style: { ...muted, fontSize: '0.6875rem' } }, '· each row carries its own')
    )
  )
}

// New $0 payments (apply-credits, 0.1.9): a row per new payment, a row per charge and credit it links, the totals. No money moves: each payment is 0.00.
function ZeroBody({ set, c }) {
  const z = set.zero
  const dateRow = set.head.find(([k]) => k === 'Books')
  const withWhy = set.items.some(row => row.why)
  const kind = { Invoice: 'Invoice', CreditMemo: 'Credit memo', JournalEntry: 'Journal entry' }

  return h(
    'div',
    { 'data-change-set-body': '', 'data-change-set-layout': 'zero', style: { display: 'grid', gap: 6, padding: '10px' } },
    h(
      'div',
      { style: { alignItems: 'baseline', display: 'flex', flexWrap: 'wrap', fontSize: '0.875rem', gap: 8 } },
      h(Pill, { c, tone: 'warn' }, `Create ${set.count} $0 payments`),
      h('span', { style: { fontWeight: 600 } }, 'Apply credits to open charges')
    ),
    h('div', { style: { ...muted, fontSize: '0.75rem' } }, `Each new payment applies the customer's credits (credit memos, credit journal entries) to the charges under it, on the date shown. No money moves: every new payment totals 0.00 and its charges equal its credits. A journal entry's open amount is its open balance for the customer on QuickBooks' A/R aging detail report today; a credit's is what is left of it to use.${z.currency ? ` Amounts are in ${z.currency}.` : ''}`),
    dateRow ? h(Field, { label: dateRow[0] }, dateRow[1]) : null,
    h(Field, { label: 'Why' }, z.reason || h('span', { style: muted }, 'each payment has its own reason (below)')),
    h(
      'div',
      { style: { margin: 0, overflowX: 'auto' } },
      h(
        'table',
        { 'data-change-set-rows': set.count, style: { borderCollapse: 'collapse', fontSize: '0.75rem', margin: 0, width: '100%' } },
        h(
          'thead',
          null,
          h('tr', null, ...['#', 'Date', 'New $0 payment / charge or credit'].map(label => h('th', { key: label, style: head }, label)),
            ...['Open before', 'Applied', 'Open after'].map(label => h('th', { key: label, style: { ...head, textAlign: 'right' } }, label)))
        ),
        h(
          'tbody',
          null,
          set.items.flatMap(row => [
            h(
              'tr',
              { 'data-change-set-row': row.position, key: `p${row.position}`, style: { borderTop: '1px solid var(--ui-stroke-tertiary)' } },
              h('td', { style: { ...cell, ...muted } }, String(row.position), h('div', { 'data-change-set-row-fingerprint': row.fingerprint, style: { fontFamily: mono, fontSize: '0.625rem' } }, row.fingerprint)),
              h('td', { style: { ...cell, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } }, row.date || '-'),
              h('td', { style: { ...cell, fontWeight: 600 } }, 'New $0 payment', h('span', { style: muted }, ` · ${row.customer}`),
                row.memo ? h('div', { 'data-change-set-memo': '', style: { ...muted, fontSize: '0.6875rem', fontWeight: 400 } }, `Memo: ${row.memo}`) : null,
                withWhy && row.why ? h('div', { style: { ...muted, fontSize: '0.6875rem', fontWeight: 400 } }, row.why) : null),
              h('td', { colSpan: 3, 'data-change-set-zero-total': row.total, style: { ...num, ...muted } }, `applies ${row.total}, totals 0.00`)
            ),
            ...row.lines.map(line =>
              h(
                'tr',
                { 'data-change-set-zero-line': `${row.position}:${line.side}:${line.txnType}:${line.invoiceId}`, key: `p${row.position}${line.txnType}${line.invoiceId}` },
                h('td', { style: cell }),
                h('td', { style: { ...cell, ...muted, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } }, line.date || '-'),
                h('td', { style: cell }, h(Pill, { c, tone: line.side === 'charge' ? 'warn' : 'success' }, line.side === 'charge' ? 'Charge' : 'Credit'), ` ${kind[line.txnType]} `,
                  line.docNumber ? `${line.docNumber} ` : '', h('span', { style: muted }, `Id ${line.invoiceId}`),
                  line.openAfter === '0.00' ? h('span', { 'data-change-set-closed': '', style: { color: c.green, fontWeight: 600, marginLeft: 6 } }, line.side === 'charge' ? 'paid in full' : 'used up') : null),
                h('td', { style: num }, line.openBefore),
                h('td', { style: { ...num, fontWeight: 600 } }, line.applied),
                h('td', { style: num }, line.openAfter)
              )
            )
          ]),
          h(
            'tr',
            { 'data-change-set-total': 'applied', style: { borderTop: '1px solid var(--ui-stroke-secondary)', fontWeight: 600 } },
            h('td', { colSpan: 4, style: cell }, `Total applied, ${set.count} new payments (no money moves)`),
            h('td', { style: num }, z.currency ? `${z.total} ${z.currency}` : z.total),
            h('td', { style: cell })
          )
        )
      )
    ),
    h('div', { 'data-change-set-summary': '', style: { fontSize: '0.75rem' } }, `Charges and credits used up in full: ${z.closed} of ${z.items} (a journal entry counts once per customer). Every new payment totals 0.00.`),
    h(
      'div',
      { 'data-change-set-fingerprint': set.fingerprint, style: { alignItems: 'baseline', borderTop: '1px solid var(--ui-stroke-tertiary)', display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 6 } },
      h('span', { style: { ...muted, fontSize: '0.6875rem' } }, 'Set fingerprint'),
      h('span', { style: { fontFamily: mono, fontWeight: 600 } }, set.fingerprint)
    )
  )
}

// ONE AR card (apply-ar, 0.1.10, RJ Dec 7): existing payments and new $0 payments mixed; ONE signed column (charges +, credits -); every item and total nets
function ArBody({ set, c }) {
  const a = set.ar
  const dateRow = set.head.find(([k]) => k === 'Books')
  const signed = value => (value.startsWith('-') ? { color: c.green } : null)

  return h(
    'div',
    { 'data-change-set-body': '', 'data-change-set-layout': 'ar', style: { display: 'grid', gap: 6, padding: '10px' } },
    h(
      'div',
      { style: { alignItems: 'baseline', display: 'flex', flexWrap: 'wrap', fontSize: '0.875rem', gap: 8 } },
      h(Pill, { c, tone: 'warn' }, `Apply ${set.count} payments and credits`),
      h('span', { style: { fontWeight: 600 } }, `Net ${a.currency ? `${a.net} ${a.currency}` : a.net}: no money moves`)
    ),
    h('div', { style: { ...muted, fontSize: '0.75rem' } }, `Each item is an existing payment (its unapplied amount is used) or a new $0 payment (a credit memo or credit journal entry is used), applied to the charges under it. One signed column: charges +, credits -; every item and every total is a net. A journal entry's open amount is the customer's on QuickBooks' A/R aging detail report today.${a.currency ? ` Amounts are in ${a.currency}.` : ''}`),
    dateRow ? h(Field, { label: dateRow[0] }, dateRow[1]) : null,
    h(Field, { label: 'Why' }, a.reason || h('span', { style: muted }, 'each item has its own reason (below)')),
    h(
      'div',
      { style: { margin: 0, overflowX: 'auto' } },
      h(
        'table',
        { 'data-change-set-rows': set.count, style: { borderCollapse: 'collapse', fontSize: '0.75rem', margin: 0, width: '100%' } },
        h(
          'thead',
          null,
          h('tr', null, ...['#', 'Date', 'Payment / charge or credit'].map(label => h('th', { key: label, style: head }, label)),
            ...['Before', 'Applied', 'After'].map(label => h('th', { key: label, style: { ...head, textAlign: 'right' } }, label)))
        ),
        h(
          'tbody',
          null,
          set.items.flatMap(row => [
            h(
              'tr',
              { 'data-change-set-row': row.position, key: `p${row.position}`, style: { borderTop: '1px solid var(--ui-stroke-tertiary)' } },
              h('td', { style: { ...cell, ...muted } }, String(row.position), h('div', { 'data-change-set-row-fingerprint': row.fingerprint, style: { fontFamily: mono, fontSize: '0.625rem' } }, row.fingerprint)),
              h('td', { style: { ...cell, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } }, row.date || '-'),
              h('td', { style: { ...cell, fontWeight: 600 } }, row.title),
              h('td', { colSpan: 3, 'data-change-set-ar-net': row.net, style: { ...num, ...muted } }, `net ${row.net}`)
            ),
            ...row.lines.map(line =>
              h(
                'tr',
                { 'data-change-set-ar-line': `${row.position}:${line.side}:${line.txnType}:${line.txnId}`, key: `p${row.position}${line.txnType}${line.txnId}` },
                h('td', { style: cell }),
                h('td', { style: { ...cell, ...muted, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } }, line.date || '-'),
                h('td', { style: cell }, h(Pill, { c, tone: line.side === 'charge' ? 'warn' : 'success' }, line.side === 'charge' ? 'Charge' : 'Credit'), ` ${line.label}`,
                  line.docNumber ? h('span', { style: muted }, ` · ${line.docNumber}`) : null,
                  line.openAfter === '0.00' ? h('span', { 'data-change-set-closed': '', style: { color: c.green, fontWeight: 600, marginLeft: 6 } }, line.side === 'charge' ? 'paid in full' : 'used up') : null),
                h('td', { style: { ...num, ...signed(line.openBefore) } }, line.openBefore),
                h('td', { style: { ...num, ...signed(line.applied), fontWeight: 600 } }, line.applied),
                h('td', { style: { ...num, ...signed(line.openAfter) } }, line.openAfter)
              )
            )
          ]),
          h(
            'tr',
            { 'data-change-set-total': 'net', style: { borderTop: '1px solid var(--ui-stroke-secondary)', fontWeight: 600 } },
            h('td', { colSpan: 4, style: cell }, `Net, ${set.count} items (no money moves)`),
            h('td', { style: num }, a.currency ? `${a.net} ${a.currency}` : a.net),
            h('td', { style: cell })
          )
        )
      )
    ),
    h('div', { 'data-change-set-summary': '', style: { fontSize: '0.75rem' } }, `Charges paid: ${a.charges}. Credits used: ${a.credits}. Net: ${a.net}. Used up in full: ${a.closed} of ${a.items} charges and credits (a journal entry counts once per customer).${a.payments ? ` Unapplied left on the ${a.payments} existing payments: ${a.unappliedLeft}.` : ''}`),
    h(
      'div',
      { 'data-change-set-fingerprint': set.fingerprint, style: { alignItems: 'baseline', borderTop: '1px solid var(--ui-stroke-tertiary)', display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 6 } },
      h('span', { style: { ...muted, fontSize: '0.6875rem' } }, 'Set fingerprint'),
      h('span', { style: { fontFamily: mono, fontWeight: 600 } }, set.fingerprint)
    )
  )
}

// -- `/4`, Dec 24: rows read from the text (record-rows, entry-rows) and bundles of sets -------------------------------------------------
const rowsTable = (attrs, headers, rows) =>
  h(
    'div',
    { style: { margin: 0, overflowX: 'auto' } },
    h(
      'table',
      { ...attrs, style: { borderCollapse: 'collapse', fontSize: '0.75rem', margin: 0, width: '100%' } },
      h('thead', null, h('tr', null, headers.map(([label, right], i) => h('th', { key: i, style: right ? { ...head, textAlign: 'right' } : head }, label)))),
      h('tbody', null, rows)
    )
  )
const opPill = (c, operation) => h(Pill, { c, tone: operation === 'delete' || operation === 'void' ? 'danger' : operation === 'create' ? 'success' : 'warn' }, operation.toUpperCase())

function rowsTitle(set) {
  const r = set.rows
  if (set.layout === RECORD_ROWS_LAYOUT) {
    if (r.kind === 'update') return `Update ${r.fields.join(', ')} on ${set.count} entries`
    const ops = [...new Set(set.items.map(row => row.operation))]
    return `${ops.map(op => op[0].toUpperCase() + op.slice(1)).join(' or ')} ${set.count} entries`
  }
  return `${set.count} entries: ${r.totals.map(t => `${t.count} ${t.operation} ${t.group}`).join(', ')}`
}

function RowsBody({ set, c }) {
  const r = set.rows
  const record = set.layout === RECORD_ROWS_LAYOUT
  const dateRow = set.head.find(([k]) => k === 'Books')
  const signed = value => (value && value.startsWith('-') ? { color: c.green } : null)
  const mixed = new Set(set.items.map(row => row.operation)).size > 1
  const entryCell = row => {
    const rest = row.parts.slice(1)
    const first = mixed ? row.parts[0].replace(/^(DELETE|VOID|UPDATE|CREATE) /, '') : row.parts[0]
    return h('td', { style: { ...cell, overflowWrap: 'anywhere' } }, mixed ? opPill(c, row.operation) : null, mixed ? ' ' : null, h('span', { style: { fontWeight: 600 } }, first),
      rest.length ? h('span', { style: muted }, ` · ${rest.join(' · ')}`) : null)
  }
  const totalsRows = r.totals.map(t =>
    h('tr', { 'data-rows-total': t.label, key: t.label }, h('td', { style: cell }, t.label), h('td', { style: num }, String(t.count)),
      ...(record ? [h('td', { style: { ...num, ...signed(t.total) } }, t.total), h('td', { style: { ...num, ...signed(t.open) } }, t.open)]
        : [h('td', { style: { ...num, ...signed(t.before) } }, t.before), h('td', { style: { ...num, ...signed(t.after), fontWeight: 600 } }, t.after)]))
  )

  return h(
    'div',
    { 'data-change-set-body': '', 'data-change-set-layout': set.layout, style: { display: 'grid', gap: 6, padding: '10px' } },
    h(
      'div',
      { style: { alignItems: 'baseline', display: 'flex', flexWrap: 'wrap', fontSize: '0.875rem', gap: 8 } },
      h(Pill, { c, tone: set.destructive ? 'danger' : 'warn' }, rowsTitle(set)),
      h('span', { style: muted }, 'one row per entry')
    ),
    (r.warnings || []).map((warning, index) => h(Banner, { c, key: index }, warning)),
    h('div', { 'data-rows-statement': '', style: { ...muted, fontSize: '0.75rem' } }, r.statement),
    record ? null : (r.notes || []).map((note, index) => h('div', { 'data-rows-note': index, key: `n${index}`, style: { fontSize: '0.75rem' } }, note)),
    dateRow ? h(Field, { label: dateRow[0] }, dateRow[1]) : null,
    h(Field, { label: 'Why' }, r.reason || h('span', { style: muted }, 'each entry has its own reason (below)')),
    rowsTable({ 'data-rows-totals': r.totals.length }, [['Totals'], ['Entries', true], ...(record ? [['Total', true], ['Open now', true]] : [['Now', true], ['After', true]])], totalsRows),
    record && r.accounts
      ? rowsTable({ 'data-rows-accounts': r.accounts.rows.length }, [['Accounts the journal entries touch'], ['Lines', true], ['Debit', true], ['Credit', true]], [
          ...r.accounts.rows.map((a, i) => h('tr', { key: i }, h('td', { style: { ...cell, overflowWrap: 'anywhere' } }, a.account), h('td', { style: num }, a.lines), h('td', { style: num }, a.debit), h('td', { style: num }, a.credit))),
          h('tr', { key: 'total', style: { fontWeight: 600 } }, h('td', { style: cell }, 'Total'), h('td', { style: num }, r.accounts.total.lines), h('td', { style: num }, r.accounts.total.debit), h('td', { style: num }, r.accounts.total.credit))
        ])
      : null,
    record
      ? rowsTable({ 'data-change-set-rows': set.count }, [['#'], [r.dateLabel === 'DATE' ? 'Date' : 'Date now → new'], ['Total', true], ['Entry | name']],
          set.items.map(row =>
            h('tr', { 'data-change-set-row': row.position, key: row.position },
              h('td', { style: { ...cell, ...muted } }, String(row.position), h('div', { 'data-change-set-row-fingerprint': row.fingerprint, style: { fontFamily: mono, fontSize: '0.625rem' } }, row.fingerprint)),
              h('td', { style: { ...cell, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } }, row.date),
              h('td', { style: { ...num, ...signed(row.total) } }, row.total),
              entryCell(row))
          ))
      : rowsTable({ 'data-change-set-rows': set.count }, [['#'], ['Date'], ['Entry | name | total, then its lines']],
          set.items.flatMap(row => [
            h('tr', { 'data-change-set-row': row.position, key: `t${row.position}`, style: { borderTop: '1px solid var(--ui-stroke-secondary)' } },
              h('td', { style: { ...cell, ...muted } }, String(row.position), h('div', { 'data-change-set-row-fingerprint': row.fingerprint, style: { fontFamily: mono, fontSize: '0.625rem' } }, row.fingerprint)),
              h('td', { style: { ...cell, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } }, row.date),
              entryCell(row)),
            ...row.subs.map((sub, i) =>
              h('tr', { 'data-rows-sub': `${row.position}:${i}`, key: `s${row.position}:${i}` }, h('td', { style: cell }), h('td', { style: cell }),
                sub.kind === 'account'
                  ? h('td', { style: { ...cell, fontVariantNumeric: 'tabular-nums' } }, h('span', null, sub.name), h('span', { style: muted }, ` · ${sub.lines} line${sub.lines === 1 ? '' : 's'}`),
                      sub.debit ? h('span', null, ` · Dr ${sub.debit}`) : null, sub.credit ? h('span', null, ` · Cr ${sub.credit}`) : null,
                      sub.more.length ? h('div', { style: { ...muted, fontSize: '0.6875rem' } }, sub.more.join(' ')) : null)
                  : h('td', { style: { ...cell, overflowWrap: 'anywhere' } }, sub.text)))
          ])),
    h(
      'div',
      { 'data-change-set-fingerprint': set.fingerprint, style: { alignItems: 'baseline', borderTop: '1px solid var(--ui-stroke-tertiary)', display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 6 } },
      h('span', { style: { ...muted, fontSize: '0.6875rem' } }, 'Set fingerprint'),
      h('span', { style: { fontFamily: mono, fontWeight: 600 } }, set.fingerprint)
    )
  )
}

/** One page of a bundle: the set drawn by the card of its own layout, or (when the result had no room for its model) its text exactly as the gateway wrote it. */
function BundlePage({ page, c }) {
  const card = page.card
  if (!card) return h('pre', { 'data-bundle-page-text': '', style: { fontFamily: mono, fontSize: '0.6875rem', margin: 0, overflowX: 'auto', padding: '10px', whiteSpace: 'pre' } }, page.text)
  if (COMPACT_BODY[card.kind]) return h(COMPACT_BODY[card.kind], { c, set: card })
  if (card.kind === 'journal') return card.items.map((item, i) => h(JournalBody, { c, card: item, key: i, review: null, set: card }))
  return card.items.map((item, i) => h(ItemBody, { c, card: item, key: i, set: card }))
}

/** A bundle: the list of sets (jump to any), one page per set with previous / next. The card's own Approve / Reject answer the WHOLE bundle (v1). */
function BundleBody({ set, c, start = 0, onPage = null }) {
  const [page, setPage0] = useState(start)
  // (onPage: the card notes the page, so a plugin reload reopens the bundle on it; see card-pages.js)
  const setPage = i => (setPage0(i), typeof onPage === 'function' ? onPage(i) : undefined)
  const at = Math.max(0, Math.min(page, set.pages.length - 1))
  const p = set.pages[at]
  const split = what => {
    const m = /^(.*?), (.*)$/.exec(what)
    return m ? [m[1], m[2]] : [what, '']
  }

  return h(
    'div',
    { 'data-change-set-body': '', 'data-change-set-layout': 'bundle', style: { display: 'grid', gap: 8, padding: '10px' } },
    h('div', { 'data-bundle-line': '', style: { ...muted, fontSize: '0.75rem' } }, set.bundleLine),
    rowsTable({ 'data-bundle-sets': set.sets }, [['Set'], ['What it does'], ['Changes', true], ['Total', true], ['Set fingerprint'], ['']],
      set.pages.map((s, i) => {
        const [what, total] = split(s.what)
        return h(
          'tr',
          { 'data-bundle-set': s.set, key: s.set, style: { background: i === at ? 'color-mix(in srgb, var(--ui-stroke-secondary) 35%, transparent)' : 'transparent' } },
          h('td', { style: { ...cell, fontWeight: i === at ? 700 : 500 } }, String(s.set)),
          h('td', { style: cell }, what, s.warnings ? h('span', { style: { color: c.red, marginLeft: 6 } }, `${s.warnings} warning${s.warnings === 1 ? '' : 's'}`) : null),
          h('td', { style: num }, String(s.count)),
          h('td', { style: num }, total),
          h('td', { style: { ...cell, fontFamily: mono, fontSize: '0.6875rem' } }, s.fingerprint),
          h('td', { style: cell }, h(Button, { c, 'data-bundle-jump': s.set, disabled: i === at, label: `Show set ${s.set}`, onClick: () => setPage(i) }, i === at ? 'Shown' : 'Show'))
        )
      })),
    h(
      'div',
      { style: { alignItems: 'center', borderTop: '1px solid var(--ui-stroke-tertiary)', display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 6 } },
      h(Button, { c, 'data-bundle-prev': '', disabled: at === 0, label: 'Previous set', onClick: () => setPage(at - 1) }, '‹'),
      h('span', { 'data-bundle-position': `${at + 1}`, style: { fontWeight: 600 } }, `Set ${at + 1} of ${set.sets}`),
      h('span', { style: { ...muted, fontFamily: mono, fontSize: '0.6875rem' } }, `fingerprint ${p.fingerprint}`),
      h(Button, { c, 'data-bundle-next': '', disabled: at === set.pages.length - 1, label: 'Next set', onClick: () => setPage(at + 1) }, '›')
    ),
    h('div', { 'data-bundle-page': p.set, style: { border: '1px solid var(--ui-stroke-tertiary)', borderRadius: 6 } }, h(BundlePage, { c, page: p })),
    h(
      'div',
      { 'data-change-set-fingerprint': set.fingerprint, style: { alignItems: 'baseline', borderTop: '1px solid var(--ui-stroke-tertiary)', display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 6 } },
      h('span', { style: { ...muted, fontSize: '0.6875rem' } }, 'Bundle fingerprint'),
      h('span', { style: { fontFamily: mono, fontWeight: 600 } }, set.fingerprint)
    )
  )
}

const COMPACT_BODY = { apply: ApplyBody, ar: ArBody, bundle: BundleBody, link: LinkBody, rows: RowsBody, uniform: UniformBody, zero: ZeroBody }

// -- a journal entry too large to draw line by line (`/4`, journal-summary): account tables, one item at a time ---------------------
const JOURNAL_TABLE_NAME = {
  'SUMMARY BY ACCOUNT': 'Summary by account', 'SUMMARY BY ACCOUNT — AFTER THIS CHANGE': 'After this change', 'SUMMARY BY ACCOUNT — BEFORE THIS CHANGE': 'Before this change (as it is now)', 'SUMMARY BY ACCOUNT — THE ENTRY AS IT IS NOW': 'The entry as it is now (what is removed)',
  'SUMMARY BY ACCOUNT / ITEM / CATEGORY': 'Summary by account, item or category', 'SUMMARY BY ACCOUNT / ITEM / CATEGORY — AFTER THIS CHANGE': 'After this change',
  'SUMMARY BY ACCOUNT / ITEM / CATEGORY — BEFORE THIS CHANGE': 'Before this change (as it is now)', 'SUMMARY BY ACCOUNT / ITEM / CATEGORY — THE ENTRY AS IT IS NOW': 'The entry as it is now (what is removed)'
}

// a large bill, invoice, credit memo, ... (`/4`, entry-summary, 0.1.19): one row per account, item or category with its line count and amount
function EntryTable({ s, fingerprint }) {
  const row = (key, label, lines, amount, style = {}) =>
    h('tr', { 'data-entry-row': key, key, style }, h('td', { style: { ...cell, overflowWrap: 'anywhere' } }, label), h('td', { style: num }, String(lines)), h('td', { style: num }, amount))

  return h(
    'div',
    { 'data-entry-table': s.name, style: { display: 'grid', gap: 4 } },
    h(
      'div',
      { style: { alignItems: 'baseline', display: 'flex', flexWrap: 'wrap', gap: 8 } },
      h('span', { style: { fontWeight: 600 } }, JOURNAL_TABLE_NAME[s.name] || s.name),
      h('span', { style: { ...muted, fontSize: '0.6875rem' } }, `${s.lineCount} lines · every line is covered by fingerprint ${fingerprint}`)
    ),
    h(
      'div',
      { style: { overflowX: 'auto' } },
      h(
        'table',
        { style: { borderCollapse: 'collapse', fontSize: '0.75rem', width: '100%' } },
        h('thead', null, h('tr', null, h('th', { style: head }, 'Account / Item / Category'), ...['Lines', 'Amount'].map(label => h('th', { key: label, style: { ...head, textAlign: 'right' } }, label)))),
        h(
          'tbody',
          null,
          s.groups.map((g, i) => row(`g${i}`, g.group, g.lines, g.amount)),
          s.other ? row('other', `… and ${s.other.count} other groups`, s.other.lines, s.other.amount, { fontStyle: 'italic' }) : null,
          row('total', 'Sum of lines', s.total.lines, s.total.amount, { fontWeight: 600 })
        )
      )
    ),
    s.subtotalLines ? h('div', { 'data-entry-subtotals': s.subtotalLines, style: { ...muted, fontSize: '0.75rem' } }, `${s.subtotalLines} subtotal line${s.subtotalLines === 1 ? '' : 's'} ${s.subtotalLines === 1 ? 'is' : 'are'} in the review files and not added into the amounts above.`) : null
  )
}

// The review PDF and CSV of a summarized set (0.1.19), beside the fingerprint the PDF's first page prints: open the PDF, save the CSV. Each click checks the
// saved file's SHA-256 against the preview's before anything opens (review-files.js); a file the agent has not fetched yet only says so.
const sizeLabel = bytes => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`)
const reviewStatus = (files, saved, kind) => {
  const f = files[kind]

  if (!f) return 'none'
  if (f.unavailable) return 'unavailable'
  if (saved.some(s => s.sha256 === f.sha256)) return 'ready'

  return saved.some(s => s.name === f.name) ? 'mismatch' : 'missing'
}

function ReviewBar({ review, fingerprint, c }) {
  const [state, setState] = useState({ busy: '', note: '', ok: false })
  const { files, saved } = review
  const pdf = files.pdf && !files.pdf.unavailable ? files.pdf : null
  const csv = files.csv && !files.csv.unavailable ? files.csv : null
  const status = { csv: reviewStatus(files, saved, 'csv'), pdf: reviewStatus(files, saved, 'pdf') }
  const waiting = ['pdf', 'csv'].filter(kind => status[kind] === 'missing')
  const click = kind => {
    setState({ busy: kind, note: '', ok: false })
    Promise.resolve(review.open(kind)).then(
      result => setState({ busy: '', note: result.note, ok: result.ok }),
      () => setState({ busy: '', note: 'The file could not be opened.', ok: false })
    )
  }
  const tip = kind => (status[kind] === 'ready' ? 'SHA-256 is checked before it opens' : status[kind] === 'mismatch' ? 'The saved file does not match this preview' : `Fetched and checked (SHA-256) when you click`)

  return h(
    'div',
    { 'data-review-files': fingerprint, style: { border: '1px solid var(--ui-stroke-tertiary)', borderRadius: 6, display: 'grid', gap: 4, padding: '6px 8px' } },
    h(
      'div',
      { style: { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8 } },
      h('span', { style: { ...muted, fontSize: '0.6875rem' } }, 'Every line, to match this card'),
      h('span', { 'data-review-fingerprint': fingerprint, style: { fontFamily: mono, fontWeight: 600 } }, fingerprint),
      pdf
        ? h(Button, { c, 'data-review-status': status.pdf, 'data-action': 'review-pdf', disabled: Boolean(state.busy), key: 'pdf', label: `Preview the full PDF of every line (${pdf.name})`, onClick: () => click('pdf'), title: tip('pdf') },
            state.busy === 'pdf' ? 'Checking…' : `Preview PDF (${[sizeLabel(pdf.size), pdf.pages ? `${pdf.pages} pages` : ''].filter(Boolean).join(' · ')})`)
        : null,
      csv
        ? h(Button, { c, 'data-review-status': status.csv, 'data-action': 'review-csv', disabled: Boolean(state.busy), key: 'csv', label: `Download the full CSV of every line (${csv.name})`, onClick: () => click('csv'), title: tip('csv') },
            state.busy === 'csv' ? 'Checking…' : `Download full CSV (${sizeLabel(csv.size)})`)
        : null
    ),
    ['pdf', 'csv'].filter(kind => files[kind]?.unavailable).map(kind => h('div', { 'data-review-unavailable': kind, key: kind, style: { ...muted, fontSize: '0.6875rem' } }, files[kind].message || `The review ${kind.toUpperCase()} is not available for this preview.`)),
    waiting.length && !state.note
      ? h('div', { 'data-review-waiting': waiting.join(' '), style: { ...muted, fontSize: '0.6875rem' } }, `Not in this chat's workspace yet: a click fetches the review ${waiting.map(k => k.toUpperCase()).join(' and ')} and checks it first.`)
      : null,
    state.note ? h('div', { 'data-review-note': state.ok ? 'ok' : 'refused', role: state.ok ? undefined : 'alert', style: { color: state.ok ? c.green : c.red, fontSize: '0.6875rem', fontWeight: 500 } }, state.note) : null
  )
}

function JournalTable({ s, c, fingerprint }) {
  const row = (key, label, lines, debit, credit, style = {}) =>
    h(
      'tr',
      { 'data-journal-row': key, key, style },
      h('td', { style: { ...cell, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' } }, label),
      h('td', { style: num }, String(lines)),
      h('td', { style: num }, debit),
      h('td', { style: num }, credit)
    )

  return h(
    'div',
    { 'data-journal-table': s.name, style: { display: 'grid', gap: 4 } },
    h(
      'div',
      { style: { alignItems: 'baseline', display: 'flex', flexWrap: 'wrap', gap: 8 } },
      h('span', { style: { fontWeight: 600 } }, JOURNAL_TABLE_NAME[s.name] || s.name),
      h('span', { style: { ...muted, fontSize: '0.6875rem' } }, `${s.total.lines} lines · every line is covered by fingerprint ${fingerprint}`)
    ),
    h(
      'div',
      { style: { overflowX: 'auto' } },
      h(
        'table',
        { style: { borderCollapse: 'collapse', fontSize: '0.75rem', width: '100%' } },
        h('thead', null, h('tr', null, h('th', { style: head }, 'Account'), ...['Lines', 'Debit', 'Credit'].map(label => h('th', { key: label, style: { ...head, textAlign: 'right' } }, label)))),
        h(
          'tbody',
          null,
          s.accounts.map((a, i) => row(`a${i}`, a.account, a.lines, a.debit, a.credit)),
          s.other ? row('other', `… and ${s.other.count} other accounts`, s.other.lines, s.other.debit, s.other.credit, { fontStyle: 'italic' }) : null,
          row('total', 'Total', s.total.lines, s.total.debit, s.total.credit, { fontWeight: 600 })
        )
      )
    ),
    h(
      'div',
      { 'data-journal-balance': s.balanced ? 'balanced' : 'unbalanced', style: { color: s.balanced ? c.green : c.red, fontSize: '0.75rem', fontWeight: 600 } },
      s.balanced ? 'Debits and credits are equal: balanced.' : `Debits and credits are NOT BALANCED (off by ${s.offBy}).`
    )
  )
}

// a value the gateway hard-wrapped inside a word keeps that break (model.js jsGlue), never a space it does not have
const pre = { whiteSpace: 'pre-wrap' }

function JournalBody({ card, c, set, review }) {
  const destructive = isDestructive(card)
  const [label, tone] = OPERATION[card.operation](card)
  const books = set.count > 1 ? set.head.find(([k]) => k === 'Books') : null
  const kv = (rows, attr) =>
    h('div', { [attr]: '', style: { display: 'grid', gap: 2 } }, rows.map(([k, v], i) => h(Field, { key: i, label: k }, v ? h('span', { style: pre }, v) : h('span', { style: muted }, '-'))))
  const section = (title, body) => h('div', { style: { display: 'grid', gap: 4 } }, h('div', { style: { ...muted, fontSize: '0.6875rem', fontWeight: 600, letterSpacing: 0.3, textTransform: 'uppercase' } }, title), body)

  return h(
    'div',
    { 'data-change-set-body': '', 'data-change-set-layout': 'journal', 'data-change-set-operation': card.operation, 'data-journal-item': card.layout, style: { display: 'grid', gap: 8, padding: '10px' } },
    h(
      'div',
      { style: { alignItems: 'baseline', display: 'flex', flexWrap: 'wrap', fontSize: '0.875rem', gap: 8 } },
      h(Pill, { c, tone }, label),
      card.balanced === null ? null : h(Pill, { c, tone: card.balanced ? 'success' : 'danger' }, card.balanced ? 'Balanced' : 'NOT BALANCED'),
      card.date ? h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, card.date) : h('span', { style: muted }, 'no date'),
      card.docNumber ? h('span', { style: { fontWeight: 600 } }, card.docNumber) : null,
      card.lineCount === null ? null : h('span', { style: muted }, `${card.lineCount} line${card.lineCount === 1 ? '' : 's'}`)
    ),
    destructive
      ? h(Banner, { c }, card.operation === 'delete' ? 'This entry will be deleted from QuickBooks. QuickBooks\' API cannot restore a deleted entry.' : 'This entry will be voided in QuickBooks: every amount set to zero. QuickBooks\' API cannot reverse a void.')
      : null,
    card.warnings.map((warning, index) => h(Banner, { c, key: index }, h('span', { style: pre }, warning))),
    h(Field, { label: 'Transaction' }, `${card.entity}${card.txnId ? ` ${card.txnId}` : ''}${card.docNumber ? ` (${card.docNumber})` : ''} · ${card.operation === 'create' ? 'new: created in QuickBooks when this is approved' : card.operation === 'update' ? 'this edits it in QuickBooks' : card.operation === 'delete' ? 'this deletes it in QuickBooks' : 'this voids it in QuickBooks'}`),
    card.dateRow ? h(Field, { label: card.dateRow[0] }, card.dateRow[1]) : null,
    books ? h(Field, { label: 'Books' }, books[1]) : null,
    h(Field, { label: 'Why' }, card.why || h('span', { style: muted }, 'no reason recorded')),
    card.sets.length ? section('What this sets', kv(card.sets, 'data-journal-sets')) : null,
    card.operation === 'update'
      ? section(
          'What changes',
          h(
            'div',
            { 'data-journal-changes': '', style: { display: 'grid', gap: 2 } },
            card.changes.map((change, i) =>
              h(
                Field,
                { key: i, label: change.label },
                h('span', { style: { ...pre, background: c.remove, borderRadius: 3, padding: '0 4px' } }, change.was),
                h('span', { style: { ...muted, padding: '0 6px' } }, '→'),
                h('span', { style: { ...pre, background: c.add, borderRadius: 3, padding: '0 4px' } }, change.now)
              )
            ),
            card.linesNote ? h(Field, { label: 'Lines' }, card.linesNote) : null
          )
        )
      : null,
    card.facts.length ? section(`The entry as it is now (it is the one that will be ${card.operation === 'delete' ? 'deleted' : 'voided'})`, kv(card.facts, 'data-journal-facts')) : null,
    review && review.files ? h(ReviewBar, { c, fingerprint: set.fingerprint, review }) : null,
    card.brief && set.briefNote ? h('div', { 'data-journal-brief-note': '', style: { ...muted, fontSize: '0.75rem' } }, set.briefNote) : null,
    card.summaries.map((s, i) => (s.entry ? h(EntryTable, { fingerprint: card.fingerprint, key: i, s }) : h(JournalTable, { c, fingerprint: card.fingerprint, key: i, s }))),
    card.meta ? h('div', { 'data-journal-meta': '', style: { ...muted, ...pre, fontSize: '0.75rem' } }, card.meta) : null,
    card.entrySummary ? h('div', { 'data-entry-files-note': '', style: { ...muted, fontSize: '0.75rem' } }, 'The review PDF and CSV show the individual lines.') : null,
    ...(() => {
      const title = card.operation === 'update' ? 'Also changes (exact fields, before → after)' : card.operation === 'create' ? 'Also sets (exact fields)' : 'Also in the entry (as it is now)'
      const [open, folded] = splitExact(isDestructive(card) ? [] : card.exact, ([k]) => k)

      return [
        open.length ? h('div', { 'data-journal-exact-open': '', key: 'exact-open' }, section(title, kv(open, 'data-journal-exact'))) : null,
        folded.length ? h(ExactFold, { count: folded.length, key: 'exact-fold' }, section(title, kv(folded, 'data-journal-exact'))) : null
      ]
    })(),
    card.exactLines.length && !isDestructive(card)
      ? section(card.operation === 'update' ? 'Also changes on lines' : card.operation === 'create' ? 'Also sets on lines' : 'Also on lines', h('ul', { 'data-journal-exact-lines': '', style: { fontSize: '0.75rem', margin: 0, paddingLeft: 18 } }, card.exactLines.map((entry, i) => h('li', { key: i, style: pre }, entry))))
      : null,
    card.layout === 'full'
      ? h(
          'details',
          { 'data-journal-text-fold': '', style: { minWidth: 0 } },
          h('summary', { style: { ...muted, cursor: 'pointer', fontSize: '0.6875rem' } }, 'Exact text QuickBooks will receive'),
          h('pre', { 'data-journal-text': '', style: { background: 'var(--ui-bg-secondary, transparent)', border: '1px solid var(--ui-stroke-tertiary)', borderRadius: 4, fontFamily: mono, fontSize: '0.6875rem', margin: 0, overflowX: 'auto', padding: 8, whiteSpace: 'pre' } }, card.body.join('\n'))
        )
      : null,
    h(
      'div',
      { 'data-change-set-fingerprint': set.fingerprint, style: { alignItems: 'baseline', borderTop: '1px solid var(--ui-stroke-tertiary)', display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 6 } },
      h('span', { style: { ...muted, fontSize: '0.6875rem' } }, set.count > 1 ? 'Set fingerprint' : 'Fingerprint'),
      h('span', { style: { fontFamily: mono, fontWeight: 600 } }, set.fingerprint),
      set.count > 1 ? h('span', { style: { ...muted, fontSize: '0.6875rem' } }, `· this change ${card.fingerprint}`) : null
    )
  )
}
const compactTitle = set =>
  set.kind === 'bundle' ? `${set.count} changes in ${set.sets} sets` : set.kind === 'rows' ? rowsTitle(set) : set.kind === 'ar' ? `${set.count} payments and credits applied to open charges (net ${set.ar.net})` : set.kind === 'zero' ? `${set.count} new $0 payments: credits applied to charges` : set.kind === 'apply' ? `${set.count} payments applied to open ${set.apply.journals ? 'invoices and journal entries' : 'invoices'}` : set.kind === 'link' ? `${set.count} ${set.link.entity}s linked to a customer/job` : `${set.count} ${set.uniform.entity} changes, the same on each`

// -- status and buttons ------------------------------------------------------------------------------------------------------
function statusLine(status, set, c) {
  switch (status.kind) {
    case 'pending':
      return { colour: c.accent, text: 'Waiting for your decision.' }
    case 'sending':
      return { text: 'Sending your answer…' }
    case 'approved':
      return { colour: c.green, text: set.count > 1 ? `Approved ✓ all ${set.count} changes` : 'Approved ✓' }
    case 'rejected':
      return { text: set.count > 1 ? `Rejected. Nothing was changed: none of the ${set.count} changes was sent.` : 'Rejected. Nothing was changed.' }
    case 'failed':
      return { colour: c.red, text: `Could not send your answer: ${status.error || 'unknown error'}. The approval card is back: answer there.` }
    default:
      return null
  }
}

const buttonBase = { borderRadius: 4, cursor: 'pointer', font: 'inherit', fontSize: '0.75rem', fontWeight: 500, lineHeight: 1.2, padding: '6px 12px' }
const Button = ({ children, onClick, disabled, kind = 'secondary', c, label, ...rest }) =>
  h(
    'button',
    {
      ...rest,
      'aria-label': label,
      disabled,
      onClick,
      style: {
        ...buttonBase,
        ...(kind === 'primary'
          ? { background: 'var(--primary, #18181b)', border: '1px solid transparent', color: 'var(--primary-foreground, #fafafa)' }
          : kind === 'danger'
            ? { background: '#dc2626', border: '1px solid transparent', color: '#fff' }
            : { background: 'transparent', border: '1px solid var(--ui-stroke-secondary)', color: 'var(--ui-text-primary)' }),
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.5 : 1
      },
      type: 'button'
    },
    children
  )

const dotColour = (card, status, c) => (status.kind === 'approved' ? c.green : status.kind === 'rejected' || status.kind === 'answered' ? 'var(--ui-text-tertiary)' : status.kind === 'failed' ? c.red : isDestructive(card) ? c.red : 'var(--ui-stroke-secondary)')

/**
 * Whether this window can draw the change set AND be trusted to stand in for the approval card. Not drawn, not taken over, when the drawing says something the
 * gateway's text does not (every account and amount drawn must be in the text), the gateway's own fields disagree with each other, or there are more fields
 * than the card can show (ADR-0067 rule 10: the card shows every field the request sets, so a card that cannot is not the approval). The native card then
 * stays on screen and shows the whole text.
 */
export function assess(set) {
  if (!set) {
    return { ok: false, reasons: ['the gateway’s preview is not in this window'] }
  }

  const reasons = []

  if (set.problems.length) reasons.push(`the preview does not agree with itself (${set.problems.join('; ')})`)

  for (const item of set.items) {
    const agreement = agreesWithText(item)

    if (!agreement.agrees) reasons.push(`the drawing does not match the text (${agreement.missing.join(', ')})`)
    if (item.fieldsMore > 0) reasons.push(`${item.fieldsMore} fields are too many to draw`)
  }

  return { ok: reasons.length === 0, reasons: [...new Set(reasons)] }
}

// -- the card ------------------------------------------------------------------------------------------------------------------
// ONE card: it is the approval. It mounts above the composer of the chat the approval belongs to, and the feature hides the native card for the very same
// request while this one is mounted (hide-native.js). Approve / Reject answer that request on the connection that chat lives on.
function ChangeSetView({ previewId, sessionId, set, store, review = null }) {
  const c = palette(useDark())

  useSyncExternalStore(store.subscribe, store.snapshot)

  const status = store.statusOf(previewId)
  const card0 = store.cardsFor(sessionId).find(item => item.previewId === previewId)
  const requestId = card0 ? card0.requestId : ''
  // Where the person was on this very card (same chat, request and preview) before a plugin reload (card-pages.js): the carousel item and the bundle page.
  // Only the place comes back; a delete/void confirmation they had opened does not (confirm starts false: they click again).
  const remembered = typeof store.cardPage === 'function' && requestId ? store.cardPage(sessionId, requestId, previewId) : null
  const remember = at => (typeof store.rememberPage === 'function' && requestId ? store.rememberPage(sessionId, requestId, previewId, at) : undefined)
  const [index, setIndex] = useState(() => (remembered ? remembered.item : 0))
  const [confirm, setConfirm] = useState(false)
  const show = i => (setIndex(i), remember({ item: i }))
  // The card's own claim (the native card for a QuickBooks write stays hidden by the store's fail safe in any case, even when this card fails).
  const takesOver = status.kind !== 'failed' && Boolean(store.routeOf(sessionId))

  useEffect(() => (takesOver && requestId ? store.claim(sessionId, requestId) : undefined), [store, takesOver, requestId, sessionId])

  const compact = Boolean(COMPACT_BODY[set.kind])
  const many = set.count > 1 && !compact
  const at = Math.min(index, set.count - 1)
  const card = set.items[at]
  const line = statusLine(status, set, c)
  const editable = status.kind === 'pending' || status.kind === 'failed'
  const destructive = set.destructive > 0
  const client = (set.head.find(([k]) => k === 'Client') || [])[1]
  const company = (set.head.find(([k]) => k === 'Company') || [])[1]
  const go = delta => {
    setConfirm(false)
    show(Math.max(0, Math.min(set.count - 1, at + delta)))
  }
  const bundle = set.kind === 'bundle'
  const approveLabel = bundle ? `Approve all ${set.sets} sets` : set.count > 1 ? `Approve all ${set.count}` : destructive ? `Approve ${set.items[0].operation}` : 'Approve'
  const rejectLabel = bundle ? `Reject all ${set.sets} sets` : set.count > 1 ? `Reject all ${set.count}` : 'Reject'
  // The click is bound to the request this card was drawn for; if the chat has moved on to another request the store answers nothing.
  const decide = choice => (setConfirm(false), void store.decide(previewId, choice, requestId))
  // A set with a delete or a void asks once more: a delete cannot be undone from here.
  // a journal-summary delete or void asks once more even on its own: one click removes hundreds of lines (0.1.18)
  // rows and bundles (Dec 24): one click removes or voids every entry listed
  const needsConfirm = destructive && (many || set.kind === 'journal' || set.kind === 'rows' || set.kind === 'bundle')

  return h(
    'section',
    {
      'data-estmere-changeset': set.fingerprint,
      'data-estmere-carousel': many ? set.count : undefined,
      'data-estmere-request': requestId || undefined,
      onKeyDown: event => {
        if (event.key === 'ArrowLeft') go(-1)
        else if (event.key === 'ArrowRight') go(1)
      },
      style: {
        border: status.kind === 'pending' ? `2px solid ${c.accent}` : '1px solid var(--ui-stroke-secondary)',
        borderRadius: 8,
        display: 'flex',
        flexDirection: 'column',
        fontSize: '0.8125rem',
        lineHeight: 1.45,
        margin: '0 0 8px',
        maxHeight: 'min(62vh, 560px)',
        maxWidth: 760,
        overflow: 'hidden'
      },
      tabIndex: -1
    },
    h(
      'header',
      { style: { alignItems: 'center', borderBottom: '1px solid var(--ui-stroke-secondary)', display: 'flex', flexWrap: 'wrap', gap: 10, padding: '8px 10px' } },
      h(
        'div',
        { style: { flex: 1, minWidth: 200 } },
        h(
          'div',
          { 'data-change-set-headline': '', style: { fontWeight: 600 } },
          compact ? compactTitle(set) : isDestructive(card) ? `${card.operation.toUpperCase()} · ${card.entity}${card.txnId ? ` ${card.txnId}` : ''}${card.docNumber ? ` (${card.docNumber})` : ''}` : many ? `${card.entity} to ${card.operation}` : set.headline,
          many ? h('span', { 'data-carousel-position': '', style: { ...muted, fontWeight: 500, marginLeft: 8 } }, `${at + 1} of ${set.count}`) : null
        ),
        h('div', { style: { ...muted, fontSize: '0.6875rem' } }, [client, company, bundle ? `bundle of ${set.sets} sets, ${set.count} changes` : set.count > 1 ? `set of ${set.count}: ${set.headline.replace(/^\d+ changes?: ?/, '')}` : 'QuickBooks change set'].filter(Boolean).join(' · '))
      ),
      many
        ? h(
            'div',
            { style: { alignItems: 'center', display: 'flex', gap: 4 } },
            h(Button, { c, 'data-carousel-prev': '', disabled: at === 0, label: 'Previous change', onClick: () => go(-1) }, '‹'),
            h(Button, { c, 'data-carousel-next': '', disabled: at === set.count - 1, label: 'Next change', onClick: () => go(1) }, '›')
          )
        : null,
      set.kind === 'journal' && set.items.some(item => item.balanced !== null)
        ? h(Pill, { c, tone: set.items.some(item => item.balanced === false) ? 'danger' : 'success' }, set.items.some(item => item.balanced === false) ? 'NOT BALANCED' : 'Balanced')
        : null,
      h(Pill, { c, tone: destructive ? 'danger' : 'warn' }, bundle ? `one decision for all ${set.sets} sets` : set.count > 1 ? `one decision for all ${set.count}` : 'preview: not yet approved')
    ),
    many
      ? h(
          'div',
          { 'data-carousel-dots': '', style: { alignItems: 'center', borderBottom: '1px solid var(--ui-stroke-tertiary)', display: 'flex', flexWrap: 'wrap', gap: 6, padding: '6px 10px' } },
          set.items.map((item, i) =>
            h(
              'button',
              {
                'aria-label': `Change ${i + 1}: ${OPERATION[item.operation](item)[0]}`,
                'data-carousel-dot': status.kind,
                key: i,
                onClick: () => (setConfirm(false), show(i)),
                style: {
                  alignItems: 'center',
                  background: i === at ? `color-mix(in srgb, ${dotColour(item, status, c)} 22%, transparent)` : 'transparent',
                  border: `2px solid ${dotColour(item, status, c)}`,
                  borderRadius: 999,
                  color: 'var(--ui-text-primary)',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  font: 'inherit',
                  fontSize: '0.6875rem',
                  fontWeight: i === at ? 700 : 500,
                  height: 24,
                  justifyContent: 'center',
                  minWidth: isDestructive(item) ? 52 : 24,
                  padding: '0 6px'
                },
                type: 'button'
              },
              isDestructive(item) ? `${item.operation.toUpperCase()} ${i + 1}` : String(i + 1)
            )
          )
        )
      : null,
    h('div', { style: { minHeight: 0, overflowY: 'auto' } },
      set.kind !== 'journal' && review && review.files ? h('div', { 'data-review-top': set.kind, style: { padding: '8px 10px 0' } }, h(ReviewBar, { c, fingerprint: set.fingerprint, review })) : null,
      compact ? h(COMPACT_BODY[set.kind], { c, onPage: p => remember({ page: p }), set, start: remembered ? remembered.page : 0 }) : set.kind === 'journal' ? h(JournalBody, { c, card, review, set }) : h(ItemBody, { c, card, set })),
    h(
      'footer',
      { 'data-change-set-actions': '', style: { alignItems: 'center', borderTop: '1px solid var(--ui-stroke-tertiary)', display: 'flex', flexWrap: 'wrap', gap: 8, padding: '8px 10px' } },
      line ? h('div', { 'data-change-set-status': status.kind, style: { color: line.colour || 'var(--ui-text-secondary, inherit)', flex: 1, fontSize: '0.75rem', fontWeight: 500, minWidth: 200 } }, line.text) : h('div', { style: { flex: 1 } }),
      editable
        ? confirm
          ? [
              h('span', { key: 'sure', style: { color: c.red, flex: '1 1 100%', fontSize: '0.75rem', fontWeight: 600 } }, bundle ? `Approve all ${set.sets} sets (${set.count} changes), including ${set.destructive} delete/void? This cannot be undone from here.` : set.count > 1 ? `Approve all ${set.count} changes, including ${set.destructive} delete/void? This cannot be undone from here.` : `Approve this ${set.items[0].operation}? This cannot be undone from here.`),
              h(Button, { c, 'data-action': 'confirm-cancel', key: 'cancel', onClick: () => setConfirm(false) }, 'Not yet'),
              h(Button, { c, 'data-action': 'approve-all-confirm', key: 'yes', kind: 'danger', onClick: () => decide('once') }, bundle ? `Yes, approve all ${set.sets} sets` : set.count > 1 ? `Yes, approve all ${set.count}` : `Yes, ${set.items[0].operation} it`)
            ]
          : [
              h(Button, { c, 'data-action': 'skip', key: 'skip', onClick: () => decide('deny') }, rejectLabel),
              h(Button, { c, 'data-action': 'approve', key: 'approve', kind: destructive ? 'danger' : 'primary', onClick: () => (needsConfirm ? setConfirm(true) : decide('once')) }, approveLabel)
            ]
        : null
    ),
    set.count > 1 && editable && !confirm
      ? h('div', { 'data-change-set-all': '', style: { ...muted, borderTop: '1px solid var(--ui-stroke-tertiary)', fontSize: '0.6875rem', padding: '6px 10px' } }, `One approval covers all ${set.count} changes, in this order. Each change is checked, written and read back on its own; one can fail while the others go through.`)
      : null
  )
}

function Note({ children, attr }) {
  return h('div', { [attr || 'data-estmere-changeset-note']: '', style: { ...muted, border: '1px dashed var(--ui-stroke-secondary)', borderRadius: 8, fontSize: '0.75rem', margin: '0 0 8px', maxWidth: 760, padding: '6px 10px' } }, children)
}

export const MISMATCH_NOTE = 'This QuickBooks approval does not match the preview the agent made, so QuickBooks will refuse it. Reject it and ask the agent to resend the preview exactly.'

/** Fail safe (Dec 28): a QuickBooks write no Estmere card vouches for. The native card stays hidden (it shows only preview_id and fingerprint); Reject only. */
export const FAIL_SAFE_TEXT = 'Estie can\u2019t show this QuickBooks change here, so it can\u2019t be approved here. Nothing has been changed. Reject it, then ask Estie to preview the change again.'
export const UNREACHABLE_TEXT = 'Estie can\u2019t reach this chat from here right now, so this QuickBooks change can\u2019t be answered here. Nothing has been approved. Reject it on this chat\u2019s approval card once it reconnects, or ask Estie to preview the change again.'

/** `entry` is a store.failSafeFor row; `onReject` sends 'deny' for exactly its request (after a fresh look). There is no Approve and no way to the native card. */
function FailSafePanel({ entry, onReject }) {
  const c = palette(useDark())

  if (entry.phase === 'preparing') return h(Note, { attr: 'data-estmere-preparing' }, 'Preparing the QuickBooks card…')
  if (entry.phase === 'settled') return h(Note, { attr: 'data-estmere-fail-safe-done' }, 'Rejected. Nothing was changed.')

  const unreachable = entry.phase === 'unreachable'
  const sending = entry.status === 'sending'

  return h(
    'div',
    { 'data-estmere-fail-safe': entry.phase, 'data-estmere-request': entry.requestId, role: 'alert', style: { alignItems: 'center', border: `1px solid ${c.red}`, borderRadius: 8, display: 'flex', flexWrap: 'wrap', fontSize: '0.75rem', gap: 8, margin: '0 0 8px', maxWidth: 760, padding: '6px 10px' } },
    h('div', { style: { color: c.red, flex: '1 1 300px' } }, unreachable ? UNREACHABLE_TEXT : FAIL_SAFE_TEXT,
      entry.status === 'failed' && entry.error ? h('div', { 'data-fail-safe-error': '', style: { marginTop: 4 } }, entry.error) : null),
    unreachable ? null : h(Button, { c, 'data-action': 'fail-safe-reject', disabled: sending, onClick: onReject }, sending ? 'Rejecting…' : 'Reject')
  )
}

/** Red, like the fingerprint warning: the plain approval card below is for a text that is not the preview's. It answers nothing and hides nothing. */
function MismatchNote() {
  const c = palette(useDark())

  return h('div', { 'data-estmere-changeset-mismatch': '', role: 'alert', style: { border: `1px solid ${c.red}`, borderRadius: 8, color: c.red, fontSize: '0.75rem', margin: '0 0 8px', maxWidth: 760, padding: '6px 10px' } }, MISMATCH_NOTE)
}

/**
 * What the feature registers above every composer. It asks the store for THIS composer's chat (the id the app hands the composer), never for the focused or
 * active chat, so with two chats or two connections open each card belongs to its own chat and answers on its own connection. A QuickBooks write approval of
 * this chat is either drawn as the card (when the gateway's preview matches and can be drawn) or gets the fail-safe panel (Reject only); its native card,
 * which shows only preview_id and fingerprint, is never the approval. Any other approval: this renders nothing for it and the native card is the whole story.
 */
/** `reviewFor(sessionId, previewId, set)`: the review PDF/CSV of a summarized set and what its buttons do (index.js, 0.1.19), or null. */
export function composerTopView(store, useComposerSession, reviewFor = null) {
  return function EstmereComposerTop() {
    const { sessionId } = useComposerSession()

    useSyncExternalStore(store.subscribe, store.snapshot)
    useEffect(() => store.retain(sessionId), [sessionId])

    // A card that has just been answered stays a few seconds, then goes: re-read when that time is up.
    const [, tick] = useState(0)
    const items = sessionId ? store.cardsFor(sessionId) : []
    const mismatch = sessionId && typeof store.mismatchesFor === 'function' ? store.mismatchesFor(sessionId).length > 0 : false
    const settling = items.some(item => item.status === 'approved' || item.status === 'rejected')

    useEffect(() => {
      if (!settling) return undefined

      const timer = setTimeout(() => tick(n => n + 1), 6100)

      return () => clearTimeout(timer)
    }, [settling, items.length])

    return h(
      'div',
      { 'data-estmere-composer-top': '' },
      mismatch ? h(MismatchNote, { key: 'mismatch' }) : null,
      // QuickBooks writes no card vouches for: "preparing" while the card may still be drawn, then the fail-safe panel (Reject only). Never the native card.
      ...(sessionId && typeof store.failSafeFor === 'function' ? store.failSafeFor(sessionId) : [])
        .filter(entry => !items.some(item => item.requestId === entry.requestId))
        .map(entry => h(FailSafePanel, { entry, key: `fs-${entry.phase}-${entry.requestId}`, onReject: () => void store.rejectUnvouched(sessionId, entry.requestId) })),
      items.map(item => {
        const set = cardOf(store.wire(item.previewId))
        const verdict = assess(set)

        // (the feature's store never draws such a preview: canDraw is assess; this is the same fail-safe panel if one ever got here)
        return verdict.ok
          ? h(ChangeSetView, { key: `${sessionId}\u0000${item.requestId}\u0000${item.previewId}`, previewId: item.previewId, review: typeof reviewFor === 'function' ? reviewFor(sessionId, item.previewId, set) : null, sessionId, set, store })
          : h(FailSafePanel, { entry: { phase: 'blocked', requestId: item.requestId, status: item.status === 'sending' ? 'sending' : item.status === 'failed' ? 'failed' : 'idle', error: item.error }, key: `${sessionId}\u0000${item.requestId}\u0000${item.previewId}`, onReject: () => void store.decide(item.previewId, 'deny', item.requestId) })
      })
    )
  }
}

const cleanFp = value => (typeof value === 'string' && /^[0-9a-f]{8,64}$/i.test(value) ? value : '')

/**
 * `::estmere-changeset{preview_id fingerprint}` is a harmless fallback now: the card does not depend on it. If the agent writes it anyway, it renders as one
 * line (never a second card) that says where the decision is and what became of it, and turns red if the fingerprint it names is not the gateway's.
 */
export function directiveView(store) {
  return {
    single: ({ attrs }) => {
      const id = attrs && attrs.preview_id
      const claimed = cleanFp(attrs && attrs.fingerprint)

      return isPreviewId(id) ? h(DirectiveLine, { claimed, id, store }) : null
    }
  }
}

function DirectiveLine({ claimed, id, store }) {
  useSyncExternalStore(store.subscribe, store.snapshot)

  const set = cardOf(store.wire(id))
  const status = store.statusOf(id)
  const c = palette(useDark())

  if (!set) return null

  const mismatch = claimed && set.fingerprint && claimed.toLowerCase() !== set.fingerprint
  const where = {
    answered: 'Answered on the approval card.',
    approved: 'Approved ✓',
    failed: 'The approval card is waiting for your answer.',
    stale: 'The approval card is waiting for your answer.',
    none: 'QuickBooks change set. The decision is on the approval card.',
    pending: 'Waiting for your decision above the message box.',
    rejected: 'Rejected. Nothing was changed.',
    sending: 'Sending your answer…'
  }[status.kind]

  return h(
    'div',
    { 'data-estmere-directive-line': status.kind, style: { color: mismatch ? c.red : 'var(--ui-text-secondary, inherit)', fontSize: '0.75rem', margin: '4px 0' } },
    mismatch ? `This message names fingerprint ${claimed}, but the gateway’s change set is ${set.fingerprint}. Trust only the fingerprint on the approval. ` : '',
    `${set.headline} · fingerprint ${set.fingerprint || '(none)'} · ${where}`
  )
}
