// xlsx-preview: synthetic workbooks (tests/fixtures/xlsx/make_fixtures.py) through the real parser, formatter, search, card finder, chat scoping and file read.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { currentCard, loadWorkbook, routeForSession, saveOriginal, sessionOfCard, workbookCardOf, XP_MAX_BYTES } from '../../src/features/xlsx-preview/cards.js'
import { BUILTIN_FORMATS, formatValue } from '../../src/features/xlsx-preview/numfmt.js'
import { cellText, searchSheet } from '../../src/features/xlsx-preview/viewer.js'
import { colName, openWorkbook, parseRef, parseSheet } from '../../src/features/xlsx-preview/workbook.js'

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
  // C7 (=B7/B4) was saved without a result: the preview calculates it and marks it
  assert.equal(s.missing, 0)
  assert.equal(s.calculated, 1)
  assert.equal(s.cells.get('7,3').calc, true)
  assert.equal(shown(s, 'C7'), '61.40%')
  assert.equal(cellText(s.cells.get('7,3'), s).calc, true)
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
    closest(sel) {
      const key = /^\[([^\]]+)\]$/.exec(sel)?.[1]

      for (let n = node; n; n = n.parentElement) if (key && key in n.attrs) return n

      return null
    },
    get ownerDocument() {
      let n = node

      while (n.parentElement) n = n.parentElement

      return { querySelector: sel => (n.closest(sel) ? n : n.querySelectorAll(sel)[0] ?? null) }
    },
    getAttribute: k => (k in attrs ? attrs[k] : null),
    hasAttribute: k => k in attrs,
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

test('card finder: only Desktop file cards for .xlsx/.xlsm/.csv/.tsv whose label is the file name', () => {
  const a = card('/workspace/out/synthetic-close.xlsx')

  assert.equal(workbookCardOf(a.name).path, '/workspace/out/synthetic-close.xlsx')
  assert.equal(workbookCardOf(card('/w/a.xlsm').name).path, '/w/a.xlsm')
  assert.equal(workbookCardOf(card('/w/a.pdf').name), null)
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

test('route: v1.x reads only the focused chat once its owner is resolved; an older Desktop only its active chat', () => {
  const atom = v => ({ get: () => v })
  const v1 = (focusedRun, focusedStored, owner, active = 'run-1') => ({ state: { activeSessionId: atom(active), focusedSessionId: atom(focusedRun), focusedSessionOwner: atom(owner), focusedStoredSessionId: atom(focusedStored) } })
  const owner = { connectionId: 'conn-b', profile: 'lead' }

  assert.deepEqual(routeForSession(v1('run-2', 'sess-2', owner), { runtime: 'run-2', sid: 'sess-2' }), { connectionId: 'conn-b', profile: 'lead' })
  // a focused tile B with the primary chat A active: A is refused
  assert.equal(routeForSession(v1('run-2', 'sess-2', owner, 'run-1'), { runtime: 'run-1', sid: 'sess-1' }), null)
  // focused but the app has not resolved which connection owns it: refused
  assert.equal(routeForSession(v1('run-2', 'sess-2', null), { runtime: 'run-2', sid: 'sess-2' }), null)
  assert.equal(routeForSession(v1('run-2', 'sess-2', owner), null), null)
  // an older Desktop (no focus atoms): only the window's active chat
  assert.deepEqual(routeForSession({ state: { activeSessionId: atom('run-1') } }, { runtime: 'run-1', sid: 'sess-1' }), {})
  assert.equal(routeForSession({ state: { activeSessionId: atom('run-1') } }, { runtime: 'run-2', sid: 'sess-2' }), null)
})

test('chat surfaces: a card takes the marker of its OWN chat view only; a chat view without a composer marker is refused, not given its neighbour\'s', () => {
  const a = card('/workspace/a.xlsx')
  const b = card('/workspace/b.xlsx')
  const surfaceA = el('div', { 'data-chat-surface': '' }, [el('div', {}, [a.card])]) // composer not mounted: no marker
  const surfaceB = el('div', { 'data-chat-surface': '' }, [el('div', {}, [b.card]), el('span', { 'data-estmere-xlsx-session': 'sess-B' })])
  const root = el('body', {}, [el('main', {}, [surfaceA, surfaceB])])

  assert.equal(sessionOfCard(a.card, root), null)
  assert.deepEqual(sessionOfCard(b.card, root), { runtime: 'sess-B', sid: 'sess-B' })

  // on a Desktop with chat surfaces, a card outside any surface is refused
  const stray = card('/workspace/c.xlsx')

  el('div', {}, [stray.card, el('span', { 'data-estmere-xlsx-session': 'sess-B' })]).parentElement = root
  root.children.push(stray.card.parentElement)
  assert.equal(sessionOfCard(stray.card, root), null)
})

test('a card Desktop reuses for another file is read as it is at click time', () => {
  const a = card('/workspace/a.xlsx')

  assert.deepEqual(currentCard(a.card), { card: a.card, path: '/workspace/a.xlsx' })
  a.name.attrs.title = '/workspace/b.xlsx'
  a.name.textContent = 'b.xlsx'
  assert.deepEqual(currentCard(a.card), { card: a.card, path: '/workspace/b.xlsx' })
  a.name.attrs.title = '/workspace/b.pdf'
  a.name.textContent = 'b.pdf'
  assert.equal(currentCard(a.card), null)
})

test('review fixes: rounding once, scaling commas after decimals, bounded fractions and format length, CRC-checked parts, bounded sheet parse', async () => {
  assert.equal(formatValue(1234.499, '#,##0').text, '1,234')
  assert.equal(formatValue(4.99499, BUILTIN_FORMATS[44]).right, '4.99 ')
  assert.equal(formatValue(1.005, '0.00').text, '1.01')
  assert.equal(formatValue(1234567, '0.0,,"M"').text, '1.2M')
  assert.equal(formatValue(1e22, '#,##0.00').text, '1E+22')

  const t = Date.now()

  formatValue(0.123456789, '# ??????????/??????????')
  formatValue(5, `0${'0'.repeat(400)}`)
  assert.ok(Date.now() - t < 500, `formats took ${Date.now() - t} ms`)

  // a part whose CRC does not match the file table is damaged, never shown
  const bad = fx('synthetic-close.xlsx').slice()
  const dv = new DataView(bad.buffer)

  for (let i = bad.length - 22; i > 0; i--) {
    if (dv.getUint32(i, true) !== 0x02014b50) continue

    const name = new TextDecoder().decode(bad.subarray(i + 46, i + 46 + dv.getUint16(i + 28, true)))

    if (name === 'xl/worksheets/sheet1.xml') dv.setUint32(i + 16, dv.getUint32(i + 16, true) ^ 1, true)
  }

  await assert.rejects((await openWorkbook(bad)).sheet(0), e => e.code === 'bad-zip')

  // the cell budget also bounds the XML tree: a sheet past it is truncated, quickly
  const wide = await openWorkbook(fx('synthetic-wide.xlsx'))
  const t2 = Date.now()
  const small = await wide.sheet(0).then(() => null)
  const xml = '<worksheet><sheetData>' + Array.from({ length: 50000 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i}</v></c></row>`).join('') + '</sheetData></worksheet>'
  const parsed = parseSheet(xml, { limits: { maxCellsPerSheet: 100, maxSheets: 1 } })

  assert.equal(small, null)
  assert.equal(parsed.truncated, true)
  assert.ok(parsed.cellCount <= 100)
  assert.ok(Date.now() - t2 < 3000)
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

// -- CSV / TSV (0.1.27) -----------------------------------------------------------------------------------------------------------------------------------

test('csv: quotes, doubled quotes, embedded line breaks, BOM; every value exactly as saved (no conversion)', async () => {
  const { openDelimited } = await import('../../src/features/xlsx-preview/csv.js')
  const book = openDelimited(fx('synthetic.csv'), '/w/synthetic.csv')
  const s = await book.sheet(0)
  const v = ref => s.cells.get(`${parseRef(ref).r},${parseRef(ref).c}`)?.v

  assert.deepEqual(book.sheets, [{ kind: 'worksheet', name: 'synthetic.csv', state: 'visible' }])
  assert.match(book.notes[0], /comma-separated/)
  assert.equal(v('A1'), 'Account') // BOM stripped
  assert.equal(v('B2'), '125,000.00')
  assert.equal(v('C2'), 'Synthetic "Co." Nov')
  assert.equal(v('D2'), '007')
  assert.equal(v('C3'), 'two\nlines')
  assert.equal(v('D3'), '=SUM(A1:A2)')
  assert.equal(s.cells.get('3,4').f, null) // a formula-looking value is text, never a formula
  assert.equal(v('A4'), 'Café & Crème')
  assert.equal(v('B4'), '(1234.50)')
  assert.equal(s.cells.get('4,2').align, 'right')
  assert.equal(s.cells.get('2,1').align, null)
  assert.equal(cellText(s.cells.get('2,4'), s).text, '007')
  assert.equal(s.maxRow, 4)
  assert.equal(s.maxCol, 4)
  assert.deepEqual(searchSheet(s, 'crème'), [{ c: 1, r: 4 }])
})

test('csv: semicolon and tab files, Windows-1252 bytes, a workbook named .csv, a cell cap', async () => {
  const { openDelimited, parseDelimited } = await import('../../src/features/xlsx-preview/csv.js')
  const semi = await openDelimited(fx('synthetic-semi.csv'), '/w/a.csv').sheet(0)

  assert.equal(semi.cells.get('2,2').v, '125.000,00')
  assert.equal(semi.maxCol, 3)

  const tsv = await openDelimited(fx('synthetic.tsv'), '/w/a.tsv').sheet(0)

  assert.equal(tsv.cells.get('3,1').v, 'Rent, utilities')

  const cp = await openDelimited(fx('synthetic-1252.csv'), '/w/a.csv').sheet(0)

  assert.equal(cp.cells.get('2,1').v, 'Café – Crème')
  assert.throws(() => openDelimited(fx('zip-named.csv'), '/w/a.csv'), e => e.code === 'not-csv')

  const capped = parseDelimited('a,b\n'.repeat(1000), ',', 100)

  assert.equal(capped.truncated, true)
  assert.ok(capped.rows.flat().length <= 100)
})

test('csv: a .csv/.tsv card gets the button; the read goes through the same chat-scoped route', async () => {
  assert.equal(workbookCardOf(card('/w/out/ledger.csv').name).path, '/w/out/ledger.csv')
  assert.equal(workbookCardOf(card('/w/out/ledger.tsv').name).path, '/w/out/ledger.tsv')
  assert.equal(workbookCardOf(card('/w/out/ledger.txt').name), null)

  const bytes = fx('synthetic.csv')
  const calls = []
  const desk = { api: async req => (calls.push(req), { dataUrl: `data:text/csv;base64,${Buffer.from(bytes).toString('base64')}` }) }
  const got = await loadWorkbook({ desk, path: '/w/out/ledger.csv', route: { connectionId: 'c', profile: 'lead' }, sid: 's-1' })

  assert.deepEqual(calls, [{ connectionId: 'c', path: '/api/fs/read-data-url?path=%2Fw%2Fout%2Fledger.csv&session_id=s-1', profile: 'lead' }])
  assert.equal((await got.workbook.sheet(0)).cells.get('1,1').v, 'Account')
})

test('csv review fixes: quote-aware delimiter choice, cap keeps parsed fields, short files, no slow alignment check, big single field', async () => {
  const { openDelimited, parseDelimited, sniffDelimiter } = await import('../../src/features/xlsx-preview/csv.js')

  assert.equal(sniffDelimiter('id,"a;b;c;d"\n1,"x;y;z;w"\n'), ',')
  assert.equal(sniffDelimiter('"memo\ntext";amount\nfoo;123\nbar;567\n'), ';')
  assert.equal(sniffDelimiter(`id,notes;tags,value\n1,"memo;${'x'.repeat(65536)}",100\n`), ',')
  assert.deepEqual(parseDelimited('id,"a;b"\n', ',').rows, [['id', 'a;b']])

  const capped = parseDelimited(`${'x,'.repeat(400000)}x`, ',', 400000)

  assert.equal(capped.truncated, true)
  assert.equal(capped.rows.flat().length, 400000)

  const edge = parseDelimited('a,b,', ',', 2)

  assert.equal(edge.truncated, true)
  assert.deepEqual(edge.rows, [['a', 'b']])
  assert.deepEqual(parseDelimited('a,b,\n', ',').rows, [['a', 'b', '']])
  assert.deepEqual(parseDelimited('a,"b ""q"" c",d\r\ne,f,g', ',').rows, [['a', 'b "q" c', 'd'], ['e', 'f', 'g']])

  for (const short of ['P', 'PK']) assert.equal((await openDelimited(new TextEncoder().encode(short), '/w/a.csv').sheet(0)).cells.get('1,1').v, short)

  const t = Date.now()

  await openDelimited(new TextEncoder().encode(`a\t${' '.repeat(64000)}x\n`), '/w/a.tsv').sheet(0)
  await openDelimited(new TextEncoder().encode('y'.repeat(4 * 1024 * 1024)), '/w/a.tsv').sheet(0)
  assert.ok(Date.now() - t < 1500, `took ${Date.now() - t} ms`)
})


// -- formulas saved without a result, calculated by the preview (0.1.29) ---------------------------------------------------------------------------------

const calcSheet = async (cells, extra = {}) => {
  const { calculateMissing } = await import('../../src/features/xlsx-preview/calc.js')
  const map = new Map()
  let missing = 0

  for (const [ref, v] of Object.entries(cells)) {
    const { c, r } = parseRef(ref)

    if (typeof v === 'string' && v.startsWith('=')) {
      map.set(`${r},${c}`, { f: v, kind: 'missing', s: 0, v: null })
      missing++
    } else if (v && typeof v === 'object') map.set(`${r},${c}`, { f: null, s: 0, ...v })
    else map.set(`${r},${c}`, { f: null, kind: typeof v === 'number' ? 'n' : typeof v === 'boolean' ? 'b' : 's', s: 0, v })
  }

  const sheet = { cells: map, missing, styles: { xfs: [] }, ...extra }

  calculateMissing(sheet)

  return ref => {
    const { c, r } = parseRef(ref)
    const cell = map.get(`${r},${c}`)

    return cell?.kind === 'missing' ? 'FORMULA' : cell?.kind === 'e' ? cell.v : cell?.v
  }
}

test('calc: the generated forecast (no saved results) is fully calculated', async () => {
  const v = await calcSheet({ B2: 10500, C2: 10400, D2: '=C2-B2', B3: 10750, C3: 10700, D3: '=C3-B3', B14: '=SUM(B2:B3)', C14: '=SUM(C2:C3)', D14: '=C14-B14' })

  assert.equal(v('D2'), -100)
  assert.equal(v('D3'), -50)
  assert.equal(v('B14'), 21250)
  assert.equal(v('D14'), -150)
})

test('calc: operators and precedence as Excel', async () => {
  const v = await calcSheet({ A1: 2, A2: '=-A1^2', A3: '=2+3*4', A4: '=(2+3)*4', A5: '=10%', A6: '="a"&A1&TRUE', A7: '=A1>1', A8: '="b">"A"', A9: '=1/0', A10: '=A9+1', A11: '=2^0.5*2^0.5', A12: '="x"+1', A13: '=B99+1', A14: '=1=TRUE' })

  assert.equal(v('A2'), 4)
  assert.equal(v('A3'), 14)
  assert.equal(v('A4'), 20)
  assert.equal(v('A5'), 0.1)
  assert.equal(v('A6'), 'a2TRUE')
  assert.equal(v('A7'), true)
  assert.equal(v('A8'), true)
  assert.equal(v('A9'), '#DIV/0!')
  assert.equal(v('A10'), '#DIV/0!')
  assert.ok(Math.abs(v('A11') - 2) < 1e-12)
  assert.equal(v('A12'), '#VALUE!')
  assert.equal(v('A13'), 1)
  assert.equal(v('A14'), false)
})

test('calc: SUM, AVERAGE, MIN, MAX, COUNT, ROUND, ABS, IF', async () => {
  const v = await calcSheet({
    A1: 1, A2: 2, A3: 'text', A4: true, A5: 4,
    B1: '=SUM(A1:A5)', B2: '=AVERAGE(A1:A5)', B3: '=MIN(A1:A5)', B4: '=MAX(A1:A5,10)', B5: '=COUNT(A1:A5)', B6: '=SUM(A1,TRUE,"3")',
    C1: '=ROUND(2.5,0)', C2: '=ROUND(-2.5,0)', C3: '=ROUND(1234.5678,-2)', C4: '=ROUND(1.005,2)', C5: '=ABS(-3)',
    D1: '=IF(A1>0,"pos","neg")', D2: '=IF(A1<0,1/0,7)', D3: '=IF(A1<0,1)', D4: '=AVERAGE(Z1:Z3)', D5: '=MAX(Z1:Z3)', D6: '=IF(A3,1,2)'
  })

  assert.equal(v('B1'), 7)
  assert.equal(v('B2'), 7 / 3)
  assert.equal(v('B3'), 1)
  assert.equal(v('B4'), 10)
  assert.equal(v('B5'), 3)
  assert.equal(v('B6'), 5)
  assert.equal(v('C1'), 3)
  assert.equal(v('C2'), -3)
  assert.equal(v('C3'), 1200)
  assert.equal(v('C4'), 1.01)
  assert.equal(v('C5'), 3)
  assert.equal(v('D1'), 'pos')
  assert.equal(v('D2'), 7) // the branch not taken is never evaluated
  assert.equal(v('D3'), false)
  assert.equal(v('D4'), '#DIV/0!')
  assert.equal(v('D5'), 0)
  assert.equal(v('D6'), '#VALUE!')
})

test('calc: anything outside the subset keeps its formula (never a guessed number)', async () => {
  const v = await calcSheet({
    A1: 5, B1: '=VLOOKUP(A1,C1:D9,2,FALSE)', B2: '=Sheet2!A1', B3: "='My sheet'!A1", B4: '=SUM(A:A)', B5: '=Revenue*2', B6: '=B6+1',
    B7: '=C7', C7: '=B7', B8: '=B1+1', B9: '=SUM(A1:A1)+', B10: '=A1:A2', B11: '=TODAY()', B12: { f: '{=SUM(A1)}', kind: 'missing', v: null }, B13: '=ROUND(A1)'
  })

  for (const ref of ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'C7', 'B8', 'B9', 'B10', 'B11', 'B12', 'B13']) assert.equal(v(ref), 'FORMULA', ref)
  assert.equal(v('A1'), 5)
})

test('calc: a huge range or a long chain stops instead of hanging', async () => {
  const cells = { A1: '=SUM(A2:XFD1048576)' }

  for (let r = 2; r <= 3000; r++) cells[`B${r}`] = `=B${r - 1}+1`
  cells.B1 = 0

  const t = Date.now()
  const v = await calcSheet(cells)

  assert.equal(v('A1'), 'FORMULA')
  assert.ok(Date.now() - t < 3000)
  assert.equal(typeof v('B10'), 'number')
})

test('calc: COUNT skips error cells, SUM propagates them; IF takes the texts TRUE/FALSE; a truncated sheet is not calculated', async () => {
  const v = await calcSheet({ A1: 1, A2: { kind: 'e', v: '#N/A' }, A3: 3, B1: '=COUNT(A1:A3)', B2: '=SUM(A1:A3)', B3: '=IF("true",1,2)', B4: '=IF("yes",1,2)' })

  assert.equal(v('B1'), 2)
  assert.equal(v('B2'), '#N/A')
  assert.equal(v('B3'), 1)
  assert.equal(v('B4'), '#VALUE!')

  const cut = await calcSheet({ A1: 1, B1: '=A1+1' }, { truncated: true })

  assert.equal(cut('B1'), 'FORMULA')
})

test('calc review fixes: grid bounds, strict number text, COUNT direct args, 15-digit text and comparisons, power domain, text limit, cached "" kept, lowercase shared refs', async () => {
  const big = 'x'.repeat(20000)
  const v = await calcSheet({
    A1: 7, A2: { kind: 'e', v: '#N/A' }, T1: big, T2: big,
    B1: '=XFE1+100', B2: '=A0+50', B3: '=A1048577+30', B4: '="0x10"+1', B5: '="20%"+1', B6: '=COUNT(A1:A2)', B7: '=COUNT("text",4,TRUE,"5")',
    C1: '=1/3&""', C2: '=IF(1/3&""="0.333333333333333",10,20)', C3: '=IF(0.1+0.2=0.3,100,0)', C4: '=0^0', C5: '=0^-1', C6: '=IF(1E308*10>0,100,0)', C7: '=(-8)^(1/3)',
    D1: '=T1&T2', D2: '=IF(LEN1,1,2)'
  })

  assert.equal(v('B1'), 'FORMULA')
  assert.equal(v('B2'), 'FORMULA')
  assert.equal(v('B3'), 'FORMULA')
  assert.equal(v('B4'), 'FORMULA') // number-like text is declined, never read the JavaScript way
  assert.equal(v('B5'), 'FORMULA')
  assert.equal(v('B6'), 1)
  assert.equal(v('B7'), 3)
  assert.equal(v('C1'), '0.333333333333333')
  assert.equal(v('C2'), 10)
  assert.equal(v('C3'), 100)
  assert.equal(v('C4'), '#NUM!')
  assert.equal(v('C5'), '#DIV/0!')
  assert.equal(v('C6'), '#NUM!')
  assert.equal(v('C7'), '#NUM!')
  assert.equal(v('D1'), '#VALUE!')
  assert.equal(v('D2'), 2) // LEN1 is a real cell (column LEN), empty

  // through the real parser: a cached empty-string result stays; a lowercase shared formula shifts to its own row
  const xml = '<worksheet><sheetData><row r="1"><c r="A1" t="str"><f>IF(B1,100,"")</f><v></v></c><c r="B1"><v>1</v></c></row>'
    + '<row r="2"><c r="C2"><f t="shared" ref="C2:C3" si="0">d2+1</f></c><c r="D2"><v>10</v></c></row>'
    + '<row r="3"><c r="C3"><f t="shared" si="0"/></c><c r="D3"><v>20</v></c></row></sheetData></worksheet>'
  const { calculateMissing } = await import('../../src/features/xlsx-preview/calc.js')
  const s = parseSheet(xml)

  calculateMissing(s)
  assert.deepEqual([s.cells.get('1,1').kind, s.cells.get('1,1').v, s.cells.get('1,1').calc], ['s', '', undefined])
  assert.equal(s.cells.get('2,3').v, 11)
  assert.equal(s.cells.get('3,3').v, 21)
})

test('calc round 2: non-finite number text and aggregate overflow never become numbers; an out-of-grid shared name is not shifted into a cell', async () => {
  const v = await calcSheet({ A1: '=1/"1e999"', A2: '=COUNT("1e999")', A3: '=IF(SUM(1E308,1E308)>0,100,0)', A4: '=AVERAGE(1E308,1E308)' })

  assert.equal(v('A1'), '#VALUE!')
  assert.equal(v('A2'), 'FORMULA') // declined, not counted
  assert.equal(v('A3'), '#NUM!')
  assert.equal(v('A4'), '#NUM!')

  const { calculateMissing } = await import('../../src/features/xlsx-preview/calc.js')
  const s = parseSheet('<worksheet><sheetData><row r="1"><c r="A1"><v>42</v></c><c r="B1"><f t="shared" ref="B1:B2" si="0">a0+100</f></c></row><row r="2"><c r="B2"><f t="shared" si="0"/></c></row></sheetData></worksheet>')

  calculateMissing(s)
  assert.equal(s.cells.get('1,2').kind, 'missing')
  assert.equal(s.cells.get('2,2').kind, 'missing')
})
