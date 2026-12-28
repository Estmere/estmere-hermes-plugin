// xlsx-preview: synthetic workbooks (tests/fixtures/xlsx/make_fixtures.py) through the real parser, formatter, search, card finder, chat scoping and file read.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { loadWorkbook, routeForSession, saveOriginal, sessionOfCard, workbookCardOf, XP_MAX_BYTES } from '../../src/features/xlsx-preview/cards.js'
import { BUILTIN_FORMATS, formatValue } from '../../src/features/xlsx-preview/numfmt.js'
import { cellText, searchSheet } from '../../src/features/xlsx-preview/viewer.js'
import { colName, openWorkbook, parseRef } from '../../src/features/xlsx-preview/workbook.js'

const here = dirname(fileURLToPath(import.meta.url))
const fx = name => new Uint8Array(readFileSync(join(here, '../fixtures/xlsx', name)))
const shown = (sheet, ref, book) => {
  const { c, r } = parseRef(ref)

  return cellText(sheet.cells.get(`${r},${c}`), sheet, book?.date1904).text
}

test('generated close workbook: tabs, cached values, formats, formulas, missing results, merges, frozen header', async () => {
  const book = await openWorkbook(fx('synthetic-close.xlsx'))

  assert.deepEqual(book.sheets.map(s => [s.name, s.state]), [['Close', 'visible'], ['Detail', 'visible'], ['Hidden calc', 'hidden']])
  assert.deepEqual(book.notes, [])

  const s = await book.sheet(0)

  assert.equal(shown(s, 'A1'), 'Synthetic Co. — November close')
  assert.deepEqual(s.merges, [{ c1: 1, c2: 4, r1: 1, r2: 1 }])
  assert.deepEqual(s.frozen, { cols: 0, rows: 3 })
  // accounting (built-in 44): $ at the left edge, number at the right, negatives in parentheses, zero as a dash
  const acct = ref => cellText(s.cells.get(`${parseRef(ref).r},${parseRef(ref).c}`), s)

  assert.deepEqual([acct('B4').left, acct('B4').right], [' $', '125,000.00 '])
  assert.equal(acct('B5').right, '(48,250.50)')
  assert.equal(acct('B6').right.trim(), '-')
  assert.equal(shown(s, 'C4'), '100.00%')
  assert.equal(shown(s, 'C5'), '-38.60%')
  assert.equal(shown(s, 'D4'), 'Nov 30, 2024')
  assert.equal(shown(s, 'D6'), 'TRUE')
  assert.equal(shown(s, 'B7'), '76,749.50')
  assert.equal(shown(s, 'D7'), '#DIV/0!')
  assert.equal(shown(s, 'A8'), 'Inline string')
  assert.equal(shown(s, 'C8'), '1,234,568')
  assert.equal(shown(s, 'D8'), 'ab')
  assert.equal(shown(s, 'F8'), 'Rich text note')
  // red negative section
  assert.deepEqual(cellText(s.cells.get('8,2'), s), { color: '#ff0000', text: '(1,234.50)' })
  // formulas are kept as text beside their cached result; a shared formula is shown shifted to its own cell
  assert.equal(s.cells.get('7,2').f, '=SUM(B4:B6)')
  assert.equal(s.cells.get('6,3').f, '=B6/$B$4')
  // a formula saved without a result is explicit, never blank and never recalculated
  assert.equal(s.missing, 1)
  assert.equal(s.cells.get('7,3').kind, 'missing')
  assert.deepEqual(cellText(s.cells.get('7,3'), s), { color: null, missing: true, text: '—' })
  // styles reach the viewer: bold title, solid header fill, theme-tinted fill, double bottom border, column widths, hidden row
  const xf = s.styles.xfs
  assert.equal(xf[s.cells.get('1,1').s].font.b, true)
  assert.equal(xf[s.cells.get('3,1').s].fill, '#305496')
  assert.equal(xf[s.cells.get('7,2').s].border.b.style, 'double')
  assert.match(xf[s.cells.get('7,2').s].fill, /^#[0-9A-F]{6}$/)
  assert.equal(s.cols.find(c => c.min === 1).width, 26)
  assert.equal(s.rows.get(9).hidden, true)
  // the hidden sheet is still readable
  assert.equal(shown(await book.sheet(2), 'A1'), '42')
})

test('macro-enabled workbook: macros and external links are named, never run or followed', async () => {
  const book = await openWorkbook(fx('synthetic-macro.xlsm'))

  assert.deepEqual(book.notes, ['This workbook contains macros. They are not run here.', 'Links to other workbooks are not followed; their last saved values are shown.'])
  assert.equal(shown(await book.sheet(0), 'B7'), '76,749.50')
})

test('bad, foreign, truncated and oversize files fail with a sentence, not a hang', async () => {
  const code = async name => {
    try {
      // sheets are parsed when their tab is opened: open the first one too
      await (await openWorkbook(name instanceof Uint8Array ? name : fx(name))).sheet(0)

      return 'opened'
    } catch (error) {
      return error.code
    }
  }

  assert.equal(await code('bad-not-zip.xlsx'), 'not-zip')
  assert.equal(await code('bad-truncated.xlsx'), 'not-zip')
  assert.equal(await code('bad-docx.xlsx'), 'not-xlsx')
  assert.equal(await code('bomb.xlsx'), 'too-large')

  // a bomb that lies about its size in the file table is stopped while inflating
  const liar = fx('bomb.xlsx').slice()
  const dv = new DataView(liar.buffer)

  for (let i = liar.length - 22; i > 0; i--) {
    if (dv.getUint32(i, true) !== 0x02014b50) continue

    const nameLen = dv.getUint16(i + 28, true)
    const name = new TextDecoder().decode(liar.subarray(i + 46, i + 46 + nameLen))

    if (name === 'xl/worksheets/sheet1.xml') dv.setUint32(i + 24, 100, true)
  }

  const book = await openWorkbook(liar)

  await assert.rejects(book.sheet(0), e => e.code === 'too-large')
})

test('number formats: the common Excel codes', () => {
  const f = (v, c) => formatValue(v, c).text
  const rows = [
    [1234.567, 'General', '1234.567'], [1 / 3, 'General', '0.333333333'], [123456789012, 'General', '1.23457E+11'], [-1234.5, '#,##0.00', '-1,234.50'],
    [-1234.5, BUILTIN_FORMATS[39], '(1,234.50)'], [0.1234, '0.0%', '12.3%'], [45291, 'm/d/yyyy', '12/31/2023'], [45291.75, 'yyyy-mm-dd hh:mm', '2023-12-31 18:00'],
    [45291.75, 'h:mm AM/PM', '6:00 PM'], [1.5, '[h]:mm:ss', '36:00:00'], [123456789, '0.00E+00', '1.23E+08'], [1234567, '#,##0,"K"', '1,235K'],
    [2.5, '# ??/??', '2 1/2'], [-1234.5, '$#,##0.00', '-$1,234.50'], [42, '000000', '000042'], [-0.001, '0.00', '0.00'], [60, 'm/d/yyyy', '2/29/1900'],
    [100, '[>=100]"big";"small"', 'big'], ['abc', '"Name: "@', 'Name: abc']
  ]

  for (const [v, c, want] of rows) assert.equal(f(v, c), want, `${v} with ${c}`)
  assert.equal(formatValue(0, '0', { date1904: true }).text, '0')
  assert.equal(formatValue(0, 'yyyy-mm-dd', { date1904: true }).text, '1904-01-01')
})

test('search covers every row of a large sheet, not just the drawn page', async () => {
  const book = await openWorkbook(fx('synthetic-wide.xlsx'))
  const s = await book.sheet(0)

  assert.equal(s.maxRow, 3000)
  assert.deepEqual(searchSheet(s, '424242'), [{ c: 1, r: 1500 }])
  assert.equal(searchSheet(s, '').length, 0)
  assert.equal(colName(28), 'AB')
})

// -- which chat a card belongs to, and the read ---------------------------------------------------------------------------------------------------------

function el(tag, attrs = {}, children = [], text = '') {
  const node = {
    attrs,
    children,
    getAttribute: k => (k in attrs ? attrs[k] : null),
    parentElement: null,
    tagName: tag.toUpperCase(),
    textContent: text,
    querySelectorAll(sel) {
      const key = /^\[([^\]]+)\]$/.exec(sel)?.[1]
      const out = []
      const walk = n => n.children.forEach(c => {
        if (key && key in c.attrs) out.push(c)
        walk(c)
      })

      walk(node)

      return out
    }
  }

  for (const c of children) c.parentElement = node

  return node
}

const card = path => {
  const name = el('span', { title: path }, [], path.split('/').pop())

  return { card: el('div', {}, [el('span'), name, el('button'), el('button')]), name }
}

test('card finder: only Desktop file cards for .xlsx/.xlsm whose label is the file name', () => {
  const a = card('/workspace/out/synthetic-close.xlsx')

  assert.equal(workbookCardOf(a.name).path, '/workspace/out/synthetic-close.xlsx')
  assert.equal(workbookCardOf(card('/w/a.xlsm').name).path, '/w/a.xlsm')
  assert.equal(workbookCardOf(card('/w/a.csv').name), null)
  assert.equal(workbookCardOf(el('span', { title: '/w/a.xlsx' }, [], 'something else')), null)
})

test('chat scoping: a card belongs to the one chat whose marker shares its nearest ancestor; two chats or none = refused', () => {
  const one = card('/workspace/a.xlsx')
  const chatA = el('div', {}, [el('div', {}, [one.card]), el('div', {}, [el('span', { 'data-estmere-xlsx-session': 'sess-A' })])])
  const two = card('/workspace/a.xlsx')
  const chatB = el('div', {}, [el('div', {}, [two.card]), el('div', {}, [el('span', { 'data-estmere-xlsx-session': 'sess-B' })])])
  const root = el('body', {}, [chatA, chatB])

  assert.deepEqual(sessionOfCard(one.card, root), { runtime: 'sess-A', sid: 'sess-A' })
  assert.deepEqual(sessionOfCard(two.card, root), { runtime: 'sess-B', sid: 'sess-B' })

  const loose = card('/workspace/a.xlsx')
  const mixed = el('div', {}, [loose.card, el('span', { 'data-estmere-xlsx-session': 'sess-A' }), el('span', { 'data-estmere-xlsx-session': 'sess-B' })])

  el('body', {}, [mixed])
  assert.equal(sessionOfCard(loose.card, mixed.parentElement), null)

  const orphan = card('/workspace/a.xlsx')

  assert.equal(sessionOfCard(orphan.card, el('body', {}, [el('div', {}, [orphan.card])])), null)
})

test('route: the focused chat reads through its own owner; any other chat is refused', () => {
  const atom = v => ({ get: () => v })
  const host = { state: { activeSessionId: atom('run-2'), focusedSessionId: atom('run-2'), focusedSessionOwner: atom({ connectionId: 'conn-b', profile: 'lead' }), focusedStoredSessionId: atom('sess-2') } }

  assert.deepEqual(routeForSession(host, { runtime: 'run-2', sid: 'sess-2' }), { connectionId: 'conn-b', profile: 'lead' })
  assert.equal(routeForSession(host, { runtime: 'run-9', sid: 'sess-9' }), null)
  assert.equal(routeForSession(host, null), null)
  // focused but owner unresolved: the active connection (the backend still checks the session belongs to it)
  assert.deepEqual(routeForSession({ state: { focusedSessionId: atom('run-2'), focusedSessionOwner: atom(null) } }, { runtime: 'run-2', sid: 'sess-2' }), {})
  // an older Desktop (no focus atoms): only the window's active chat
  assert.deepEqual(routeForSession({ state: { activeSessionId: atom('run-1') } }, { runtime: 'run-1', sid: 'sess-1' }), {})
  assert.equal(routeForSession({ state: { activeSessionId: atom('run-1') } }, { runtime: 'run-2', sid: 'sess-2' }), null)
})

test('read: one /api/fs/read-data-url call on the chat\'s route with its session id; revision = SHA-256; refusals become sentences', async () => {
  const bytes = fx('synthetic-close.xlsx')
  const calls = []
  const desk = { api: async req => (calls.push(req), { dataUrl: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${Buffer.from(bytes).toString('base64')}` }) }
  const got = await loadWorkbook({ desk, now: () => 7, path: '/workspace/out/synthetic close.xlsx', route: { connectionId: 'conn-b', profile: 'lead' }, sid: 'sess-2' })

  assert.deepEqual(calls, [{ connectionId: 'conn-b', path: '/api/fs/read-data-url?path=%2Fworkspace%2Fout%2Fsynthetic%20close.xlsx&session_id=sess-2', profile: 'lead' }])
  assert.deepEqual(got.revision, { readAt: 7, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length })
  assert.equal(got.workbook.sheets.length, 3)

  const fail = async error => loadWorkbook({ desk: { api: async () => Promise.reject(new Error(error)) }, path: '/w/a.xlsx', route: {}, sid: 's' }).catch(e => e.code)

  assert.equal(await fail('HTTP 413: File too large'), 'too-large')
  assert.equal(await fail('HTTP 404: Session not found'), 'missing')
  assert.equal(await fail('HTTP 403: Forbidden'), 'denied')
  assert.equal(await loadWorkbook({ desk: { api: async () => ({ dataUrl: 'data:text/plain;base64,aGVsbG8=' }) }, path: '/w/a.xlsx', route: {}, sid: 's' }).catch(e => e.code), 'not-zip')
  assert.equal(XP_MAX_BYTES, 25 * 1024 * 1024)
})

test('download: Desktop\'s own save path for that chat\'s route and session', async () => {
  const calls = []
  const res = await saveOriginal({ desk: { saveGatewayFile: async req => (calls.push(req), { saved: true }) }, path: '/workspace/out/a.xlsx', route: { connectionId: 'conn-b', profile: 'lead' }, sid: 'sess-2' })

  assert.deepEqual(calls, [{ connectionId: 'conn-b', path: '/workspace/out/a.xlsx', profile: 'lead', sessionId: 'sess-2', suggestedName: 'a.xlsx' }])
  assert.equal(res.ok, true)
})
