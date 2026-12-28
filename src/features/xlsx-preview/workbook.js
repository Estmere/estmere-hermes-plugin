// An .xlsx workbook read for display only: sheets, cached cell values, number formats, fonts, fills, borders, alignment, column widths, row heights, merged
// cells and frozen panes. Formulas are shown as text next to their cached result; a formula saved without a result is marked `missing` (this preview never
// recalculates). Macros (vbaProject.bin), external links, connections, images and charts are never run, loaded or fetched: they are only counted, so the
// viewer can say they were left out.
import { openZip, XlsxError } from './zip.js'
import { parseXml, xall, xkid, xkids } from './xml.js'
import { BUILTIN_FORMATS } from './numfmt.js'

export const XW_LIMITS = Object.freeze({ maxCellsPerSheet: 400_000, maxSheets: 250 })
const XW_FORMULA_BUDGET = 32 * 1024 * 1024

const XW_INDEXED = ['000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF', '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF',
  '00FFFF', '800000', '008000', '000080', '808000', '800080', '008080', 'C0C0C0', '808080', '9999FF', '993366', 'FFFFCC', 'CCFFFF', '660066', 'FF8080', '0066CC',
  'CCCCFF', '000080', 'FF00FF', 'FFFF00', '00FFFF', '800080', '800000', '008080', '0000FF', '00CCFF', 'CCFFFF', 'CCFFCC', 'FFFF99', '99CCFF', 'FF99CC', 'CC99FF',
  'FFCC99', '3366FF', '33CCCC', '99CC00', 'FFCC00', 'FF9900', 'FF6600', '666699', '969696', '003366', '339966', '003300', '333300', '993300', '993366', '333399',
  '333333']
// Office default theme: lt1, dk1, lt2, dk2 order as Excel indexes theme colours (0 = lt1/window, 1 = dk1/text, 2 = lt2, 3 = dk2, 4.. accents)
const XW_THEME = ['FFFFFF', '000000', 'E7E6E6', '44546A', '4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47', '0563C1', '954F72']

/** "B12" -> {r: 12, c: 2} (1-based), or null. */
export function parseRef(ref) {
  const m = /^\$?([A-Z]{1,3})\$?(\d{1,7})$/.exec(String(ref || '').toUpperCase())

  if (!m) return null

  let c = 0

  for (const ch of m[1]) c = c * 26 + (ch.charCodeAt(0) - 64)

  return { c, r: Number(m[2]) }
}

/** 1 -> "A", 28 -> "AB". */
export function colName(c) {
  let s = ''
  let n = c

  while (n > 0) {
    const k = (n - 1) % 26

    s = String.fromCharCode(65 + k) + s
    n = Math.floor((n - 1) / 26)
  }

  return s
}

function xwTint(hex, tint) {
  if (!tint) return hex

  const ch = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16))
  const out = ch.map(v => Math.round(tint < 0 ? v * (1 + tint) : v + (255 - v) * tint))

  return out.map(v => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('').toUpperCase()
}

function xwColor(el, theme) {
  if (!el) return null

  const a = el.attrs
  let hex = null

  if (a.rgb && /^[0-9A-Fa-f]{6,8}$/.test(a.rgb)) hex = a.rgb.slice(-6).toUpperCase()
  else if (a.theme !== undefined) hex = theme[Number(a.theme)] ?? null
  else if (a.indexed !== undefined) {
    const i = Number(a.indexed)

    hex = i === 64 || i === 65 ? null : (XW_INDEXED[i] ?? null)
  }

  if (!hex) return null

  return `#${xwTint(hex, Number(a.tint) || 0)}`
}

function xwTheme(xml) {
  if (!xml) return XW_THEME

  const scheme = xall(parseXml(xml), 'clrScheme')[0]

  if (!scheme) return XW_THEME

  const pick = name => {
    const el = xkid(scheme, name)
    const c = el && (xkid(el, 'srgbClr') || xkid(el, 'sysClr'))

    return c ? (c.attrs.val && c.name === 'srgbClr' ? c.attrs.val : c.attrs.lastClr || null) : null
  }
  const order = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink']
  const out = order.map((n, i) => (pick(n) || XW_THEME[i]).toUpperCase())

  return out
}

function xwStyles(xml, theme) {
  const out = { xfs: [] }

  if (!xml) return out

  const doc = parseXml(xml)
  const ss = xkid(doc, 'styleSheet')
  const numFmts = new Map(Object.entries(BUILTIN_FORMATS).map(([k, v]) => [Number(k), v]))

  for (const nf of xkids(xkid(ss, 'numFmts'), 'numFmt')) numFmts.set(Number(nf.attrs.numFmtId), nf.attrs.formatCode ?? 'General')

  const fonts = xkids(xkid(ss, 'fonts'), 'font').map(f => {
    const v = name => xkid(f, name)
    const on = name => {
      const el = v(name)

      return !!el && el.attrs.val !== '0' && el.attrs.val !== 'false'
    }

    return {
      b: on('b'),
      color: xwColor(v('color'), theme),
      i: on('i'),
      name: v('name')?.attrs.val ?? null,
      strike: on('strike'),
      sz: Number(v('sz')?.attrs.val) || null,
      u: !!v('u') && v('u').attrs.val !== 'none'
    }
  })
  const fills = xkids(xkid(ss, 'fills'), 'fill').map(f => {
    const p = xkid(f, 'patternFill')

    if (!p || !p.attrs.patternType || p.attrs.patternType === 'none') return null

    return xwColor(xkid(p, 'fgColor'), theme) ?? xwColor(xkid(p, 'bgColor'), theme)
  })
  const borders = xkids(xkid(ss, 'borders'), 'border').map(b => {
    const side = name => {
      const el = xkid(b, name)

      return el && el.attrs.style && el.attrs.style !== 'none' ? { color: xwColor(xkid(el, 'color'), theme) ?? '#000000', style: el.attrs.style } : null
    }

    return { b: side('bottom'), l: side('left') ?? side('start'), r: side('right') ?? side('end'), t: side('top') }
  })

  out.xfs = xkids(xkid(ss, 'cellXfs'), 'xf').map(xf => {
    const a = xf.attrs
    const al = xkid(xf, 'alignment')?.attrs ?? {}
    const id = Number(a.numFmtId) || 0

    return {
      align: { h: al.horizontal ?? null, indent: Number(al.indent) || 0, v: al.vertical ?? null, wrap: al.wrapText === '1' || al.wrapText === 'true' },
      border: borders[Number(a.borderId) || 0] ?? null,
      fill: fills[Number(a.fillId) || 0] ?? null,
      font: fonts[Number(a.fontId) || 0] ?? null,
      numFmt: numFmts.get(id) ?? 'General',
      numFmtId: id
    }
  })

  return out
}

function xwSharedStrings(xml) {
  if (!xml) return []

  return xkids(xkid(parseXml(xml), 'sst'), 'si').map(xwRichText)
}

function xwRichText(si) {
  const t = xkid(si, 't')

  if (t) return t.text

  // rich text runs; phonetic runs (rPh) are not part of the shown text
  return xkids(si, 'r').map(r => xkid(r, 't')?.text ?? '').join('')
}

const xwResolve = (base, target) => {
  if (!target) return null
  if (target.startsWith('/')) return target.slice(1)

  const parts = base.split('/').slice(0, -1)

  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop()
    else if (seg !== '.') parts.push(seg)
  }

  return parts.join('/')
}

function xwRels(xml, partPath) {
  const out = new Map()

  if (!xml) return out

  for (const r of xkids(xkid(parseXml(xml), 'Relationships'), 'Relationship')) {
    out.set(r.attrs.Id, { external: r.attrs.TargetMode === 'External', target: r.attrs.TargetMode === 'External' ? r.attrs.Target : xwResolve(partPath, r.attrs.Target), type: r.attrs.Type || '' })
  }

  return out
}

const xwRelsPath = part => {
  const i = part.lastIndexOf('/')

  return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`
}

// Shift the relative A1 references of a shared formula from its anchor cell to another cell (display only).
function xwShift(formula, dr, dc) {
  if (!dr && !dc) return formula

  let out = ''
  let i = 0

  while (i < formula.length) {
    const ch = formula[i]

    // a structured reference (Table1[q1], Table1[[#This Row],[Amount]]) names table columns, never cells: copied as written
    if (ch === '[') {
      let depth = 0
      let k = i

      for (; k < formula.length; k++) {
        // inside a table column name an apostrophe escapes the next character ('[ '] '# '')
        if (formula[k] === "'" && depth > 0) {
          k++
          continue
        }

        if (formula[k] === '[') depth++
        else if (formula[k] === ']' && --depth === 0) break
      }

      out += formula.slice(i, k + 1)
      i = k + 1
      continue
    }

    if (ch === '"' || ch === "'") {
      const end = formula.indexOf(ch, i + 1)
      const stop = end < 0 ? formula.length : end + 1

      out += formula.slice(i, stop)
      i = stop
      continue
    }

    const m = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_(])/.exec(formula.slice(i))
    const prev = i > 0 ? formula[i - 1] : ''

    if (m && !/[A-Za-z0-9_.]/.test(prev)) {
      let c = 0

      for (const k of m[2].toUpperCase()) c = c * 26 + (k.charCodeAt(0) - 64)

      // past Excel's grid it is a defined name, not a cell: left as written
      if (c > 16384 || Number(m[4]) < 1 || Number(m[4]) > 1048576) {
        out += m[0]
        i += m[0].length
        continue
      }

      const col = m[1] ? c : c + dc
      const row = m[3] ? Number(m[4]) : Number(m[4]) + dr

      out += col >= 1 && row >= 1 ? `${m[1]}${colName(col)}${m[3]}${row}` : '#REF!'
      i += m[0].length
      continue
    }

    out += ch
    i++
  }

  return out
}

/**
 * Parse one worksheet part into what the viewer draws.
 * @returns {{cells: Map<string, object>, maxRow, maxCol, cols, rows, merges, frozen, truncated, cellCount, missing, defaultColWidth, defaultRowHeight}}
 */
export function parseSheet(xml, { shared = [], styles = { xfs: [] }, limits = XW_LIMITS } = {}) {
  // about four elements per kept cell (row, c, v, f) plus the sheet's other parts; past that the sheet is truncated, not built
  const doc = parseXml(xml, { maxNodes: limits.maxCellsPerSheet * 4 + 20_000 })
  const ws = xkid(doc, 'worksheet') ?? xkid(doc, 'dialogsheet')
  const cells = new Map()
  const rows = new Map()
  let maxRow = 0
  let maxCol = 0
  let truncated = doc.truncated === true
  let missing = 0
  let formulaChars = 0
  const sharedF = new Map() // si -> {f, r, c}
  const fmt = xkid(ws, 'sheetFormatPr')?.attrs ?? {}
  const cols = xkids(xkid(ws, 'cols'), 'col').map(c => ({ hidden: c.attrs.hidden === '1' || c.attrs.hidden === 'true', max: Number(c.attrs.max), min: Number(c.attrs.min), s: Number(c.attrs.style) || 0, width: c.attrs.width !== undefined ? Number(c.attrs.width) : null }))
  let count = 0

  for (const row of xkids(xkid(ws, 'sheetData'), 'row')) {
    const r = Number(row.attrs.r) || maxRow + 1

    if (row.attrs.ht !== undefined || row.attrs.hidden !== undefined) rows.set(r, { hidden: row.attrs.hidden === '1' || row.attrs.hidden === 'true', ht: row.attrs.ht !== undefined ? Number(row.attrs.ht) : null })

    let nextC = 1

    for (const c of xkids(row, 'c')) {
      const ref = parseRef(c.attrs.r) ?? { c: nextC, r }

      nextC = ref.c + 1

      if (count >= limits.maxCellsPerSheet) {
        truncated = true
        break
      }

      const t = c.attrs.t || 'n'
      const vEl = xkid(c, 'v')
      const fEl = xkid(c, 'f')
      const s = Number(c.attrs.s) || 0
      let formula = null

      if (fEl) {
        const fa = fEl.attrs

        if (fa.t === 'shared' && fa.si !== undefined) {
          if (fEl.text) sharedF.set(fa.si, { c: ref.c, f: fEl.text, r: ref.r })

          const base = sharedF.get(fa.si)

          // shown shifted to its own cell, within a budget; a very long one is named by its anchor instead of copied into every cell
          formula = !base ? null : base.f.length > 2000 || formulaChars > XW_FORMULA_BUDGET ? `${base.f.slice(0, 200)}… (shared from ${colName(base.c)}${base.r})` : xwShift(base.f, ref.r - base.r, ref.c - base.c)
        } else formula = fEl.text || null

        if (formula !== null && fa.t === 'array') formula = `{=${formula}}`
        else if (formula !== null) formula = `=${formula}`
        if (formula !== null) formulaChars += formula.length
      }

      let value = null
      let kind = 'blank'
      const raw = vEl ? vEl.text : null

      if (t === 'inlineStr') {
        const is = xkid(c, 'is')

        value = is ? xwRichText(is) : ''
        kind = 's'
      } else if (t === 'str' && vEl) {
        // a formula whose saved result is text, possibly empty ("" is a real result, not a missing one)
        value = raw ?? ''
        kind = 's'
      } else if (raw === null || raw === '') {
        if (fEl) {
          kind = 'missing'
          missing++
        }
      } else if (t === 's') {
        const i = Number(raw)

        value = Number.isInteger(i) && i >= 0 && i < shared.length ? shared[i] : ''
        kind = 's'
      } else if (t === 'str') {
        value = raw
        kind = 's'
      } else if (t === 'b') {
        value = raw === '1' || raw === 'true'
        kind = 'b'
      } else if (t === 'e') {
        value = raw
        kind = 'e'
      } else if (t === 'd') {
        value = raw
        kind = 'd'
      } else {
        const n = Number(raw)

        value = Number.isFinite(n) ? n : raw
        kind = Number.isFinite(n) ? 'n' : 's'
      }

      if (kind === 'blank' && !s) continue

      cells.set(`${ref.r},${ref.c}`, { f: formula, kind, s, v: value })
      count++

      if (kind !== 'blank') {
        if (ref.r > maxRow) maxRow = ref.r
        if (ref.c > maxCol) maxCol = ref.c
      }
    }

    if (truncated) break
  }

  const merges = xkids(xkid(ws, 'mergeCells'), 'mergeCell').map(m => {
    const [a, b] = String(m.attrs.ref || '').split(':')
    const p = parseRef(a)
    const q = parseRef(b ?? a)

    return p && q ? { c1: Math.min(p.c, q.c), c2: Math.max(p.c, q.c), r1: Math.min(p.r, q.r), r2: Math.max(p.r, q.r) } : null
  }).filter(Boolean)

  for (const m of merges) {
    if (m.r2 > maxRow) maxRow = Math.min(m.r2, maxRow + 200)
    if (m.c2 > maxCol) maxCol = Math.min(m.c2, maxCol + 50)
  }

  const pane = xall(xkid(ws, 'sheetViews'), 'pane')[0]?.attrs
  const frozen = pane && (pane.state === 'frozen' || pane.state === 'frozenSplit') ? { cols: Math.max(0, Math.floor(Number(pane.xSplit) || 0)), rows: Math.max(0, Math.floor(Number(pane.ySplit) || 0)) } : { cols: 0, rows: 0 }
  const view = xall(xkid(ws, 'sheetViews'), 'sheetView')[0]?.attrs ?? {}

  return {
    cellCount: count,
    cells,
    cols,
    defaultColWidth: fmt.defaultColWidth !== undefined ? Number(fmt.defaultColWidth) : fmt.baseColWidth !== undefined ? Number(fmt.baseColWidth) + 0.71 : 8.43,
    defaultRowHeight: Number(fmt.defaultRowHeight) || 15,
    frozen,
    gridLines: view.showGridLines !== '0' && view.showGridLines !== 'false',
    maxCol,
    maxRow,
    merges,
    missing,
    rows,
    styles,
    truncated
  }
}

/**
 * Open a workbook from its bytes. Sheets are parsed on demand (`sheet(i)`), the rest up front.
 * @param {Uint8Array} bytes
 * @returns {Promise<{sheets: Array<{name, state, kind}>, date1904: boolean, notes: string[], sheet: (i: number) => Promise<object>}>}
 */
export async function openWorkbook(bytes, limits = XW_LIMITS) {
  const zip = openZip(bytes)
  const rootRels = xwRels(await zip.text('_rels/.rels'), '')
  const officeRel = [...rootRels.values()].find(r => /\/officeDocument$/.test(r.type) && !r.external)
  const wbPath = officeRel?.target ?? (zip.has('xl/workbook.xml') ? 'xl/workbook.xml' : null)
  const wbXml = wbPath ? await zip.text(wbPath) : null

  if (!wbXml) {
    throw new XlsxError('not-xlsx', zip.has('word/document.xml') || zip.has('ppt/presentation.xml') ? 'This file is an Office document, not a workbook.' : 'This file is not an Excel workbook (.xlsx).')
  }

  const wb = xkid(parseXml(wbXml), 'workbook')

  if (!wb) throw new XlsxError('not-xlsx', 'This file is not an Excel workbook (.xlsx).')

  const rels = xwRels(await zip.text(xwRelsPath(wbPath)), wbPath)
  const relOf = type => [...rels.values()].find(r => r.type.endsWith(`/${type}`) && !r.external)
  const theme = xwTheme(relOf('theme') ? await zip.text(relOf('theme').target) : null)
  const styles = xwStyles(relOf('styles') ? await zip.text(relOf('styles').target) : null, theme)
  const shared = xwSharedStrings(relOf('sharedStrings') ? await zip.text(relOf('sharedStrings').target) : null)
  const date1904 = ['1', 'true'].includes(xkid(wb, 'workbookPr')?.attrs.date1904)
  const notes = []
  const names = zip.names()

  if (names.some(n => /(^|\/)vbaProject\.bin$/i.test(n))) notes.push('This workbook contains macros. They are not run here.')
  if (names.some(n => /^xl\/externalLinks\//i.test(n))) notes.push('Links to other workbooks are not followed; their last saved values are shown.')
  if (names.some(n => /^xl\/connections\.xml$/i.test(n) || /^xl\/queryTables\//i.test(n))) notes.push('Data connections are not refreshed.')
  if (names.some(n => /^xl\/(drawings|charts|media)\//i.test(n))) notes.push('Charts, images and shapes are not shown.')
  if (names.some(n => /^xl\/pivotTables\//i.test(n))) notes.push('Pivot tables show their last saved values.')

  // fullCalcOnLoad: the program that saved the file (XlsxWriter, openpyxl scripts) asks Excel to recalculate on open, so the saved results may be
  // placeholders (often 0) or out of date. They are still what is shown; the person is told, never handed a number that looks final.
  const staleCache = ['1', 'true'].includes(xkid(wb, 'calcPr')?.attrs.fullCalcOnLoad)

  if (staleCache) notes.push('This file asks Excel to recalculate its formulas when opened, so the saved results shown for formula cells (amber bottom line) may be placeholders or out of date. Open it in Excel, or have the agent run xlsx-recalc, for final numbers.')

  const sheetEls = xkids(xkid(wb, 'sheets'), 'sheet').slice(0, limits.maxSheets)
  const sheets = sheetEls.map(s => {
    const rel = rels.get(s.attrs.id ?? s.attrs['r:id'])
    const kind = !rel ? 'missing' : /\/worksheet$/.test(rel.type) ? 'worksheet' : /\/chartsheet$/.test(rel.type) ? 'chartsheet' : 'other'

    return { kind, name: s.attrs.name ?? 'Sheet', path: rel && !rel.external ? rel.target : null, state: s.attrs.state || 'visible' }
  })

  if (!sheets.length) throw new XlsxError('not-xlsx', 'This workbook has no sheets.')

  const cache = new Map()

  return {
    date1904,
    notes,
    staleCache,
    sheets: sheets.map(({ kind, name, state }) => ({ kind, name, state })),
    async sheet(i) {
      if (cache.has(i)) return cache.get(i)

      const s = sheets[i]

      if (!s) throw new XlsxError('no-sheet', 'That sheet does not exist.')
      if (s.kind !== 'worksheet' || !s.path) {
        const out = { empty: s.kind === 'chartsheet' ? 'This is a chart sheet. Charts are not shown here.' : 'This sheet could not be read.' }

        cache.set(i, out)

        return out
      }

      const xml = await zip.text(s.path)

      if (xml === null) throw new XlsxError('bad-zip', `Sheet "${s.name}" is missing from the file.`)

      const out = parseSheet(xml, { limits, shared, styles })

      cache.set(i, out)

      return out
    }
  }
}
