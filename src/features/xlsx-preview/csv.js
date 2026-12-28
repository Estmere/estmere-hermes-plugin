// CSV / TSV in the same read-only viewer: one sheet, every cell shown exactly as the file spells it (no number, date or formula conversion, so `007`,
// `1e5` and `=SUM(A1)` stay text). Quotes, doubled quotes, embedded line breaks, CRLF and a UTF-8 BOM are handled; a file that is not valid UTF-8 is read as
// Windows-1252 (what Excel writes on Windows). The delimiter is `\t` for .tsv, else whichever of `,` `;` `\t` `|` splits the first lines most consistently.
import { XlsxError } from './zip.js'

export const CSV_LIMITS = Object.freeze({ maxCells: 400_000 })
const CSV_DELIMS = [',', ';', '\t', '|']
const CSV_NUMERIC = /^\s*[-+(]?\$?\s*\d[\d,]*(\.\d+)?%?\)?\s*$|^\s*[-+]?\d*\.\d+(e[-+]?\d+)?\s*$/i

export function decodeText(bytes) {
  let start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0

  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2))
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2))

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(start))
  } catch {
    start = 0

    try {
      return new TextDecoder('windows-1252').decode(bytes)
    } catch {
      return new TextDecoder('utf-8').decode(bytes)
    }
  }
}

/** Split delimited text into rows of fields (RFC 4180, tolerant). Stops at `maxCells`; returns {rows, truncated}. */
export function parseDelimited(text, delim, maxCells = CSV_LIMITS.maxCells) {
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  let cells = 0
  let truncated = false
  const n = text.length
  const endField = () => {
    row.push(field)
    field = ''
    cells++
  }
  const endRow = () => {
    endField()
    rows.push(row)
    row = []
  }

  for (let i = 0; i < n; i++) {
    const c = text[i]

    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else quoted = false
      } else field += c
    } else if (c === '"' && field === '') quoted = true
    else if (c === delim) endField()
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      endRow()
    } else field += c

    if (cells >= maxCells) {
      truncated = i < n - 1
      break
    }
  }

  if (!truncated && (field !== '' || row.length)) endRow()

  return { rows, truncated }
}

/** The delimiter that splits the first lines into the same (largest) number of fields most often. */
export function sniffDelimiter(text, path = '') {
  if (/\.tsv$/i.test(path)) return '\t'

  const sample = text.slice(0, 64 * 1024).split(/\r?\n/).filter(l => l !== '').slice(0, 20)
  let best = ','
  let bestScore = 0

  for (const d of CSV_DELIMS) {
    const counts = sample.map(line => parseDelimited(line, d, 10_000).rows[0]?.length ?? 1)
    const top = counts[0] ?? 1
    const score = top > 1 ? counts.filter(k => k === top).length * top : 0

    if (score > bestScore) {
      bestScore = score
      best = d
    }
  }

  return best
}

/** A delimited file as the viewer's workbook shape: one sheet, text cells. */
export function openDelimited(bytes, path = '', limits = CSV_LIMITS) {
  if (bytes.length && bytes.subarray(0, 4).every((b, i) => b === [0x50, 0x4b, 0x03, 0x04][i])) {
    throw new XlsxError('not-csv', 'This file is a zip (likely a workbook) named as CSV. Download it to open it.')
  }

  const text = decodeText(bytes)

  if (/\u0000/.test(text.slice(0, 4096))) throw new XlsxError('not-csv', 'This file is not text, so it cannot be shown as CSV.')

  const delim = sniffDelimiter(text, path)
  const { rows, truncated } = parseDelimited(text, delim, limits.maxCells)
  const cells = new Map()
  const width = []
  let maxCol = 0

  rows.forEach((fields, r) => {
    fields.forEach((v, c) => {
      if (v === '') return

      cells.set(`${r + 1},${c + 1}`, { align: CSV_NUMERIC.test(v) ? 'right' : null, f: null, kind: 's', s: 0, v })
      if (r < 500) width[c + 1] = Math.max(width[c + 1] ?? 0, Math.min(v.length, 60))
    })
    if (fields.length > maxCol) maxCol = fields.length
  })

  const cols = width.map((w, c) => (w === undefined ? null : { hidden: false, max: c, min: c, s: 0, width: Math.max(6, Math.min(50, w + 2)) })).filter(Boolean)
  const name = { ',': 'comma', ';': 'semicolon', '\t': 'tab', '|': 'pipe' }[delim]
  const sheet = {
    cellCount: cells.size,
    cells,
    cols,
    defaultColWidth: 10,
    defaultRowHeight: 15,
    frozen: { cols: 0, rows: 0 },
    gridLines: true,
    maxCol,
    maxRow: rows.length,
    merges: [],
    missing: 0,
    rows: new Map(),
    styles: { xfs: [] },
    truncated
  }

  return {
    date1904: false,
    notes: [`Text file (${name}-separated): every value is shown exactly as saved; nothing is converted or calculated.`],
    sheet: async () => sheet,
    sheets: [{ kind: 'worksheet', name: String(path).split(/[\\/]/).pop() || 'CSV', state: 'visible' }]
  }
}
