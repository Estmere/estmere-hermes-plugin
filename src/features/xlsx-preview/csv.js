// CSV / TSV in the same read-only viewer: one sheet, every cell shown exactly as the file spells it (no number, date or formula conversion, so `007`,
// `1e5` and `=SUM(A1)` stay text). Quotes, doubled quotes, embedded line breaks, CRLF and a UTF-8 BOM are handled; a file that is not valid UTF-8 is read as
// Windows-1252 (what Excel writes on Windows). The delimiter is `\t` for .tsv, else whichever of `,` `;` `\t` `|` splits the first lines most consistently.
import { XlsxError } from './zip.js'

export const CSV_LIMITS = Object.freeze({ maxCells: 400_000 })
const CSV_DELIMS = [',', ';', '\t', '|']
// tested on a trimmed copy of at most 40 characters (no overlapping quantifiers, so no backtracking blow-up); the cell value is never changed
const CSV_NUMERIC = /^[-+(]?\$?\d[\d,]*(\.\d+)?%?\)?$|^[-+]?\d*\.\d+(e[-+]?\d+)?$/i
const csvNumeric = v => v.length <= 40 && CSV_NUMERIC.test(v.trim())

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

/** Split delimited text into rows of fields (RFC 4180, tolerant). Stops at `maxCells` fields, keeping every field parsed so far; returns {rows, truncated, badQuotes}
 *  (`badQuotes`: fields where a quote sat inside unquoted text or text followed a closing quote, a sign the delimiter is wrong). Fields are sliced from the text
 *  in ranges, never built a character at a time. */
export function parseDelimited(text, delim, maxCells = CSV_LIMITS.maxCells) {
  const rows = []
  let row = []
  let cells = 0
  let truncated = false
  let badQuotes = 0
  let i = 0
  const n = text.length

  while (i <= n) {
    if (cells >= maxCells) {
      truncated = i < n
      break
    }

    let value

    if (text[i] === '"') {
      // quoted field: runs to the next quote not doubled
      const parts = []
      let j = i + 1

      for (;;) {
        const q = text.indexOf('"', j)

        if (q < 0) {
          parts.push(text.slice(j))
          j = n
          break
        }

        parts.push(text.slice(j, q))

        if (text[q + 1] === '"') {
          parts.push('"')
          j = q + 2
        } else {
          j = q + 1
          break
        }
      }

      value = parts.join('')

      // text after the closing quote, up to the delimiter or line end, is kept (and counted as a quoting slip)
      let k = j

      while (k < n && text[k] !== delim && text[k] !== '\n' && text[k] !== '\r') k++
      if (k > j) {
        value += text.slice(j, k)
        badQuotes++
      }

      i = k
    } else {
      let k = i

      while (k < n && text[k] !== delim && text[k] !== '\n' && text[k] !== '\r') k++
      value = text.slice(i, k)
      if (value.includes('"')) badQuotes++
      i = k
    }

    row.push(value)
    cells++

    if (i >= n) {
      rows.push(row)
      row = []
      break
    }

    if (text[i] === delim) {
      i++
      // a delimiter promises one more field: past the cap, that is a truncation even at the very end
      if (cells >= maxCells) {
        truncated = true
        break
      }
      if (i >= n) {
        row.push('')
        cells++
        rows.push(row)
        row = []
        break
      }
      continue
    }

    // line end
    if (text[i] === '\r' && text[i + 1] === '\n') i++
    i++
    rows.push(row)
    row = []
    if (i >= n) break
  }

  if (row.length) rows.push(row)

  return { badQuotes, rows, truncated }
}

/** The delimiter that splits the first records (quote-aware) into the same number of fields most consistently, with the fewest quoting slips. */
export function sniffDelimiter(text, path = '') {
  if (/\.tsv$/i.test(path)) return '\t'

  const sample = text.slice(0, 64 * 1024)
  let best = ','
  let bestScore = -Infinity

  for (const d of CSV_DELIMS) {
    const { badQuotes, rows } = parseDelimited(sample, d, 5_000)
    // a sample cut short ends inside a record: leave that record out when there are others
    const whole = text.length > sample.length && rows.length > 1 ? rows.slice(0, -1) : rows
    const recs = whole.slice(0, 30).filter(r => !(r.length === 1 && r[0] === ''))
    const top = recs[0]?.length ?? 1

    if (top < 2) continue

    const consistent = recs.filter(r => r.length === top).length / recs.length
    // consistency first, then no quoting slips, then (barely) more columns
    const score = consistent * 100 - badQuotes * 10 + Math.min(top, 20) * 0.1

    if (score > bestScore) {
      bestScore = score
      best = d
    }
  }

  return best
}

/** A delimited file as the viewer's workbook shape: one sheet, text cells. */
export function openDelimited(bytes, path = '', limits = CSV_LIMITS) {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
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

      cells.set(`${r + 1},${c + 1}`, { align: csvNumeric(v) ? 'right' : null, f: null, kind: 's', s: 0, v })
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
