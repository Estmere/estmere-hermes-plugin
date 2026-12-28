// Excel number formats, read-only: the text a cell's cached value shows with its format code (the common subset: General, digits and grouping, decimals,
// percent, scientific, simple fractions, currency/accounting sections, colours, conditions, dates and times in the 1900 and 1904 systems). A code this
// does not understand falls back to General, so a value is never hidden; it is shown plainly instead.

export const BUILTIN_FORMATS = Object.freeze({
  0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00',
  5: '"$"#,##0_);\\("$"#,##0\\)', 6: '"$"#,##0_);[Red]\\("$"#,##0\\)', 7: '"$"#,##0.00_);\\("$"#,##0.00\\)', 8: '"$"#,##0.00_);[Red]\\("$"#,##0.00\\)',
  9: '0%', 10: '0.00%', 11: '0.00E+00', 12: '# ?/?', 13: '# ??/??', 14: 'm/d/yyyy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy',
  18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: 'm/d/yyyy h:mm',
  37: '#,##0 ;(#,##0)', 38: '#,##0 ;[Red](#,##0)', 39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;[Red](#,##0.00)',
  41: '_(* #,##0_);_(* \\(#,##0\\);_(* "-"_);_(@_)', 42: '_("$"* #,##0_);_("$"* \\(#,##0\\);_("$"* "-"_);_(@_)',
  43: '_(* #,##0.00_);_(* \\(#,##0.00\\);_(* "-"??_);_(@_)', 44: '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)',
  45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mm:ss.0', 48: '##0.0E+0', 49: '@'
})

const NF_COLORS = { black: '#000000', blue: '#0000ff', cyan: '#00ffff', green: '#008000', magenta: '#ff00ff', red: '#ff0000', white: '#ffffff', yellow: '#b8a000' }
const NF_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const NF_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const nfCache = new Map()

/** Split a format code into its sections at `;` outside quotes, brackets and escapes. */
function nfSections(code) {
  const out = []
  let cur = ''
  let q = false
  let br = false

  for (let i = 0; i < code.length; i++) {
    const c = code[i]

    if (q) {
      cur += c
      if (c === '"') q = false
    } else if (c === '\\' || c === '_' || c === '*') {
      cur += c + (code[i + 1] ?? '')
      i++
    } else if (c === '"') {
      q = true
      cur += c
    } else if (c === '[') {
      br = true
      cur += c
    } else if (c === ']') {
      br = false
      cur += c
    } else if (c === ';' && !br) {
      out.push(cur)
      cur = ''
    } else cur += c
  }

  out.push(cur)

  return out
}

/** Tokens of one section: {t:'lit', v} | {t:'fill'} | {t:'num', v} | {t:'date', v} | {t:'text'}; plus colour and condition. */
function nfTokens(section) {
  const toks = []
  let color = null
  let cond = null
  let elapsed = false
  let i = 0
  const lit = v => {
    const last = toks[toks.length - 1]

    if (last && last.t === 'lit') last.v += v
    else toks.push({ t: 'lit', v })
  }

  while (i < section.length) {
    const c = section[i]
    const rest = section.slice(i)
    let m

    if (c === '"') {
      const end = section.indexOf('"', i + 1)
      const stop = end < 0 ? section.length : end

      lit(section.slice(i + 1, stop))
      i = stop + 1
    } else if (c === '\\') {
      lit(section[i + 1] ?? '')
      i += 2
    } else if (c === '_') {
      lit(' ')
      i += 2
    } else if (c === '*') {
      toks.push({ t: 'fill' })
      i += 2
    } else if (c === '[') {
      const end = section.indexOf(']', i)
      const inner = section.slice(i + 1, end < 0 ? section.length : end)

      i = end < 0 ? section.length : end + 1

      if ((m = /^(<=|>=|<>|<|>|=)\s*(-?[\d.]+(?:[eE][+-]?\d+)?)$/.exec(inner))) cond = { op: m[1], v: Number(m[2]) }
      else if (/^(h+|m+|s+)$/i.test(inner)) {
        elapsed = true
        toks.push({ t: 'date', v: `[${inner.toLowerCase()}]` })
      } else if (inner[0] === '$') {
        const sym = inner.slice(1).split('-')[0]

        if (sym) lit(sym)
      } else if (NF_COLORS[inner.toLowerCase()]) color = NF_COLORS[inner.toLowerCase()]
      else if (/^color\s*\d+$/i.test(inner)) color = color ?? null
    } else if ((m = /^(am\/pm|a\/p)/i.exec(rest))) {
      toks.push({ t: 'date', v: m[1].toLowerCase() === 'a/p' ? 'a/p' : 'am/pm', raw: m[1] })
      i += m[1].length
    } else if ((m = /^(y+|m+|d+|h+|s+)/i.exec(rest))) {
      toks.push({ t: 'date', v: m[1].toLowerCase() })
      i += m[1].length
    } else if ((m = /^\.0+/.exec(rest)) && toks.some(t => t.t === 'date')) {
      toks.push({ t: 'date', v: m[0] })
      i += m[0].length
    } else if (c === '@') {
      toks.push({ t: 'text' })
      i++
    } else if ('0#?.,%'.includes(c) || ((c === 'E' || c === 'e') && /^[eE][+-]/.test(rest)) || c === '/') {
      if (c === 'E' || c === 'e') {
        toks.push({ t: 'num', v: rest.slice(0, 2).toUpperCase() })
        i += 2
      } else {
        toks.push({ t: 'num', v: c })
        i++
      }
    } else {
      lit(c)
      i++
    }
  }

  const isDate = toks.some(t => t.t === 'date' && /^(\[?[ymdhs]|am\/pm|a\/p|\.0)/.test(t.v))

  // m/mm after h or before s means minutes
  if (isDate) {
    const dates = toks.filter(t => t.t === 'date')

    dates.forEach((t, k) => {
      if (t.v === 'm' || t.v === 'mm') {
        const prev = dates.slice(0, k).reverse().find(d => !/^(am\/pm|a\/p|\.0+)$/.test(d.v))
        const next = dates.slice(k + 1).find(d => !/^(am\/pm|a\/p|\.0+)$/.test(d.v))

        if ((prev && /^\[?h/.test(prev.v)) || (next && /^\[?s/.test(next.v))) t.minute = true
      }
    })
  } else {
    // in a number section, date-looking letters are literals
    for (const t of toks) if (t.t === 'date') Object.assign(t, { t: 'lit', v: t.raw ?? t.v })
  }

  return { color, cond, elapsed, isDate, toks }
}

function nfCompile(code) {
  if (nfCache.has(code)) return nfCache.get(code)
  // a code longer than any real one is shown as General rather than parsed
  if (code.length > 255) return { general: true, sections: [] }

  const sections = nfSections(code).map(nfTokens)
  const out = { general: /^general$/i.test(code.trim()) || code.trim() === '', sections }

  if (nfCache.size > 500) nfCache.clear()
  nfCache.set(code, out)

  return out
}

/** Excel's General: up to 11 characters, switching to scientific for very large or very small numbers. */
export function generalNumber(v) {
  if (!Number.isFinite(v)) return String(v)
  if (v === 0) return '0'

  const a = Math.abs(v)

  if (a >= 1e11 || a < 1e-9) {
    const [mant, exp] = v.toExponential(5).split('e')
    const e = Number(exp)

    return `${String(Number(mant))}E${e < 0 ? '-' : '+'}${String(Math.abs(e)).padStart(2, '0')}`
  }

  const intDigits = a >= 1 ? Math.floor(Math.log10(a)) + 1 : 1
  const decimals = Math.max(0, 10 - intDigits - (v < 0 ? 1 : 0))
  let s = v.toFixed(Math.min(decimals, 20))

  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '')

  return s === '-0' ? '0' : s
}

function nfGroup(intStr) {
  return intStr.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

function nfRound(v, decimals) {
  // once, at the shown precision, from the value as Excel holds it (15 significant digits), half away from zero
  if (Math.abs(v) >= 1e15) return Math.abs(v)

  const s = Math.abs(v).toPrecision(15)
  const n = Number(`${s}e${decimals}`)

  return Number.isFinite(n) ? Number(`${Math.round(n)}e-${decimals}`) : Math.abs(v)
}

function nfNumber(value, sec) {
  const nums = sec.toks.filter(t => t.t === 'num').map(t => t.v)
  const code = nums.join('')
  let v = value
  const pct = (code.match(/%/g) || []).length

  v *= 100 ** pct

  const first = sec.toks.findIndex(t => t.t === 'num' && t.v !== '%')
  let last = -1

  sec.toks.forEach((t, k) => {
    if (t.t === 'num' && t.v !== '%') last = k
  })

  let body = ''
  const sci = code.match(/^([0#?,]*)(?:\.([0#?]*))?E([+-])([0#?]+)/)
  const frac = /\//.test(code) ? code.match(/^([0#?,]*?)([0#?]+)\/([0#?]+|\d+)$/) : null

  if (sci) {
    const decimals = (sci[2] || '').length
    const intPh = sci[1].replace(/,/g, '').length || 1

    if (v === 0) body = `${(0).toFixed(decimals)}E${sci[3] === '+' ? '+' : ''}${'0'.repeat(sci[4].length)}`
    else {
      let e = Math.floor(Math.log10(Math.abs(v)))

      // engineering-style grouping when the integer part has several placeholders (##0.0E+0)
      if (intPh > 1) e = Math.floor(e / intPh) * intPh

      let mant = Math.abs(v) / 10 ** e

      mant = nfRound(mant, decimals)

      if (mant >= 10 ** Math.max(1, intPh)) {
        mant /= 10 ** Math.max(1, intPh)
        e += Math.max(1, intPh)
      }

      const es = String(Math.abs(e)).padStart(sci[4].length, '0')

      body = `${mant.toFixed(decimals)}E${e < 0 ? '-' : sci[3] === '+' ? '+' : ''}${es}`
    }
  } else if (frac) {
    const a = Math.abs(v)
    const slash = sec.toks.findIndex(t => t.t === 'num' && t.v === '/')
    let k = slash - 1

    while (k >= 0 && sec.toks[k].t === 'num') k--
    // a whole-number part is a group of placeholders before the numerator, separated from it by a literal (usually a space)
    const hasWhole = k >= 0 && sec.toks[k].t === 'lit' && sec.toks.slice(0, k).some(t => t.t === 'num')
    let whole = hasWhole ? Math.floor(a) : 0
    const f = a - whole
    const fixedDen = /^\d+$/.test(frac[3]) ? Number(frac[3]) : null
    const maxDen = fixedDen ? Math.min(fixedDen, 100000) : 10 ** Math.min(frac[3].length, 3) - 1
    let best = [0, 1]

    if (fixedDen) best = [Math.round(f * maxDen), maxDen]
    else {
      let err = Infinity

      for (let d = 1; d <= maxDen; d++) {
        const n = Math.round(f * d)
        const e = Math.abs(f - n / d)

        if (e < err - 1e-12) {
          err = e
          best = [n, d]
        }
      }
    }

    if (best[0] === best[1] && best[1] > 0) {
      whole += 1
      best = [0, 1]
    }

    body = best[0] === 0 ? String(whole) : `${whole ? `${whole} ` : ''}${best[0]}/${best[1]}`
  } else {
    const dot = code.indexOf('.')
    const intCode = dot < 0 ? code.replace(/%/g, '') : code.slice(0, dot)
    const decCode = dot < 0 ? '' : code.slice(dot + 1).replace(/[%,]/g, '')
    // trailing commas scale by 1000 each
    const scale = (code.replace(/%/g, '').match(/,+$/) || [''])[0].length
    const intPh = dot < 0 ? intCode.replace(/,+$/, '') : intCode
    const grouping = /[0#?],[0#?]/.test(intPh)

    v /= 1000 ** scale

    const decPh = decCode.replace(/[^0#?]/g, '')
    const decimals = decPh.length
    const minDec = (decPh.match(/^0*/) || [''])[0].length
    const r = nfRound(v, decimals)
    let [ip, dp = ''] = r.toFixed(decimals).split('.')
    const minInt = (intPh.match(/0/g) || []).length
    const spaceInt = (intPh.match(/\?/g) || []).length

    if (ip === '0' && minInt === 0) ip = ''
    ip = ip.padStart(minInt, '0')

    if (grouping) ip = nfGroup(ip)
    if (ip.length < minInt + spaceInt) ip = ip.padStart(minInt + spaceInt, ' ')

    // optional decimals: '#' drops a trailing zero, '?' shows a space in its place
    let cut = dp.length

    while (cut > minDec && dp[cut - 1] === '0') cut--
    dp = dp.slice(0, cut) + [...decPh.slice(cut)].map(c => (c === '?' ? ' ' : '')).join('')

    body = ip + (dot >= 0 ? `.${dp}` : '')
    if (body === '' || body === '.') body = '0'
  }

  let pre = ''
  let post = ''

  sec.toks.forEach((t, k) => {
    if (t.t === 'lit') {
      if (first < 0 || k < first) pre += t.v
      else if (k > last) post += t.v
    } else if (t.t === 'num' && t.v === '%') {
      if (k < first) pre += '%'
      else post += '%'
    } else if (t.t === 'text') post += ''
  })

  // literals between whole-number placeholders (zip+4 00000-0000, phone (000) 000-0000, 000-00-0000): the digits are laid into the pattern from the right,
  // any extra leading digits going before the first placeholder (as Excel does)
  const inner = first >= 0 ? sec.toks.slice(first, last + 1) : []

  // only plain zero/#/? masks with real separators: grouping or scaling commas, decimals, empty literals keep the ordinary path
  if (inner.some(t => t.t === 'lit' && t.v !== '') && !inner.some(t => t.t === 'lit' && t.v === '') && !inner.some(t => t.t === 'num' && /[.E/%,]/.test(t.v)) && !inner.some(t => t.t === 'fill' || t.t === 'date')) {
    const digits = body.replace(/\D/g, '')
    let d = digits.length - 1
    let laid = ''

    for (let k = inner.length - 1; k >= 0; k--) {
      const t = inner[k]

      if (t.t === 'lit') laid = t.v + laid
      else if (t.t === 'num' && /[0#?]/.test(t.v)) {
        const ch = d >= 0 ? digits[d--] : t.v === '0' ? '0' : t.v === '?' ? ' ' : ''

        laid = ch + laid
      }
    }

    if (d >= 0) laid = digits.slice(0, d + 1) + laid

    return { body: laid, post, pre }
  }

  return { body, post, pre }
}

/** Excel serial date (1900 or 1904 system) -> parts, or null when out of range. */
export function serialToParts(serial, date1904 = false) {
  if (!Number.isFinite(serial) || serial < 0 || serial > 2958465.99999) return null

  let days = Math.floor(serial)
  const frac = serial - days
  let ms

  if (date1904) ms = Date.UTC(1904, 0, 1) + days * 86400000
  // serial 0 is Excel's "January 0, 1900" (a time on its own shows as that date)
  else if (days === 0) return { d: 0, dow: 6, m: 1, y: 1900, ...nfTime(frac) }
  else if (days === 60) return { d: 29, dow: 3, m: 2, y: 1900, ...nfTime(frac) }
  else {
    const serialDays = days

    if (days > 60) days -= 1
    ms = Date.UTC(1899, 11, 31) + days * 86400000

    const dt = new Date(ms)
    // Excel counts 1900 as a leap year, so before March 1900 its weekdays are one off the real calendar (1/1/1900 is a Sunday in Excel)
    const dow = serialDays < 61 ? (serialDays + 6) % 7 : dt.getUTCDay()

    return { d: dt.getUTCDate(), dow, m: dt.getUTCMonth() + 1, y: dt.getUTCFullYear(), ...nfTime(frac) }
  }

  const dt = new Date(ms)

  return { d: dt.getUTCDate(), dow: dt.getUTCDay(), m: dt.getUTCMonth() + 1, y: dt.getUTCFullYear(), ...nfTime(frac) }
}

function nfTime(frac) {
  const totalMs = Math.round(frac * 86400000)
  const h = Math.floor(totalMs / 3600000)
  const min = Math.floor((totalMs % 3600000) / 60000)
  const s = Math.floor((totalMs % 60000) / 1000)

  return { h, min, ms: totalMs % 1000, s }
}

function nfDate(value, sec, date1904) {
  const subSec = sec.toks.find(t => t.t === 'date' && /^\.0+$/.test(t.v))
  // round to the shown precision: whole seconds unless sub-seconds are shown
  const unit = subSec ? 86400 * 10 ** (subSec.v.length - 1) : 86400
  const rounded = Math.round(value * unit) / unit
  const p = serialToParts(rounded, date1904)

  if (!p) return null

  const ampm = sec.toks.some(t => t.t === 'date' && (t.v === 'am/pm' || t.v === 'a/p'))
  const pad = (n, w) => String(n).padStart(w, '0')
  let out = ''

  for (const t of sec.toks) {
    if (t.t === 'lit') out += t.v
    else if (t.t === 'num') out += t.v
    else if (t.t === 'date') {
      const v = t.v

      if (v === '[h]' || v === '[hh]') out += pad(Math.floor(rounded * 24), v.length - 2)
      else if (v === '[m]' || v === '[mm]') out += pad(Math.floor(rounded * 1440), v.length - 2)
      else if (v === '[s]' || v === '[ss]') out += pad(Math.floor(rounded * 86400), v.length - 2)
      else if (/^y+$/.test(v)) out += v.length <= 2 ? pad(p.y % 100, 2) : String(p.y)
      else if (/^m+$/.test(v) && t.minute) out += v.length >= 2 ? pad(p.min, 2) : String(p.min)
      else if (v === 'm') out += String(p.m)
      else if (v === 'mm') out += pad(p.m, 2)
      else if (v === 'mmm') out += NF_MONTHS[p.m - 1].slice(0, 3)
      else if (v === 'mmmmm') out += NF_MONTHS[p.m - 1][0]
      else if (/^m+$/.test(v)) out += NF_MONTHS[p.m - 1]
      else if (v === 'd') out += String(p.d)
      else if (v === 'dd') out += pad(p.d, 2)
      else if (v === 'ddd') out += NF_DAYS[p.dow].slice(0, 3)
      else if (/^d+$/.test(v)) out += NF_DAYS[p.dow]
      else if (/^h+$/.test(v)) {
        const h = ampm ? ((p.h + 11) % 12) + 1 : p.h

        out += v.length >= 2 ? pad(h, 2) : String(h)
      } else if (/^s+$/.test(v)) out += v.length >= 2 ? pad(p.s, 2) : String(p.s)
      else if (/^\.0+$/.test(v)) out += `.${pad(Math.floor(p.ms / 10 ** (4 - v.length)), v.length - 1)}`
      else if (v === 'am/pm') out += p.h < 12 ? 'AM' : 'PM'
      else if (v === 'a/p') out += p.h < 12 ? 'A' : 'P'
    }
  }

  return out
}

// a section draws its own sign when a "-" or "(" is written before its first digit placeholder ("-0.00", "(0.00)", "-$0.00"); a unit after the number
// (0" (USD)", 0" post-tax") does not count
const nfOwnSign = sec => {
  const first = sec.toks.findIndex(t => t.t === 'num')

  return first > 0 && /[-(]/.test(sec.toks.slice(0, first).map(t => (t.t === 'lit' ? t.v : '')).join(''))
}

const nfTest = (cond, v) => {
  if (!cond) return null

  switch (cond.op) {
    case '<': return v < cond.v
    case '<=': return v <= cond.v
    case '>': return v > cond.v
    case '>=': return v >= cond.v
    case '=': return v === cond.v
    case '<>': return v !== cond.v
    default: return null
  }
}

/**
 * The text Excel shows for a cached value with a format code.
 * @param {number|string|boolean|null} value
 * @param {string} code
 * @param {{date1904?: boolean}} [opts]
 * @returns {{text: string, color: string|null}}
 */
export function formatValue(value, code, opts = {}) {
  const plain = text => ({ color: null, text })

  if (value === null || value === undefined) return plain('')
  if (typeof value === 'boolean') return plain(value ? 'TRUE' : 'FALSE')

  const fmt = nfCompile(typeof code === 'string' ? code : 'General')

  if (typeof value === 'string') {
    const textSec = fmt.sections.length >= 4 ? fmt.sections[3] : fmt.sections.find(s => s.toks.some(t => t.t === 'text'))

    if (!textSec) return plain(value)

    return { color: textSec.color, text: textSec.toks.map(t => (t.t === 'lit' ? t.v : t.t === 'text' ? value : '')).join('') }
  }

  if (typeof value !== 'number' || !Number.isFinite(value)) return plain(String(value))
  // General, and beyond the digits a number format can spell out
  if (fmt.general || Math.abs(value) >= 1e21) return plain(generalNumber(value))

  try {
    const secs = fmt.sections
    let sec = secs[0]
    let showMinus = value < 0 // a section of its own for negatives draws its own sign (parentheses), so no minus is added

    if (secs.some(s => s.cond)) {
      const hit = secs.slice(0, 3).find(s => nfTest(s.cond, value) === true)

      sec = hit ?? secs.slice(0, 3).find(s => !s.cond) ?? secs[0]
      // a section for values below a bound ([<0], [<=-100]) draws its own sign; so does any section that writes its own - or ( (never a double sign).
      // Otherwise a negative keeps its minus, so a fallback section never hides that a number is negative.
      if (hit && /</.test(hit.cond.op)) showMinus = false
      if (nfOwnSign(sec)) showMinus = false
    } else if (value < 0 && secs.length >= 2) {
      sec = secs[1]
      showMinus = false
    } else if (value === 0 && secs.length >= 3) {
      sec = secs[2]
    }

    if (!sec.toks.some(t => t.t === 'num' || t.t === 'date') && sec.toks.some(t => t.t === 'lit' || t.t === 'fill')) {
      // a section of literals only (e.g. the "-" of an accounting zero)
      return { color: sec.color, text: sec.toks.map(t => (t.t === 'lit' ? t.v : '')).join('') }
    }

    if (sec.isDate) {
      const text = nfDate(value, sec, !!opts.date1904)

      return text === null ? plain('#######') : { color: sec.color, text }
    }

    const { body, post, pre } = nfNumber(Math.abs(value), sec)
    // a negative value keeps its minus even when it rounds to zero (Excel shows -0.00 for -0.001)
    const minus = showMinus ? '-' : ''
    const text = `${minus}${pre}${body}${post}`
    const fillAt = sec.toks.findIndex(t => t.t === 'fill')
    const firstNum = sec.toks.findIndex(t => t.t === 'num')

    // a fill (`* `, accounting formats) pushes what follows it to the right edge of the cell: hand the two sides back separately
    if (fillAt >= 0 && (firstNum < 0 || fillAt < firstNum)) {
      // an automatic minus goes at the left edge with what precedes the fill (Excel: "-$      0.00")
      const left = minus + sec.toks.slice(0, fillAt).map(t => (t.t === 'lit' ? t.v : '')).join('')

      if (text.startsWith(left)) return { color: sec.color, left, right: text.slice(left.length), text }
    }

    return { color: sec.color, text }
  } catch {
    return plain(generalNumber(value))
  }
}

/** True when a format code shows dates or times. */
export function isDateFormat(code) {
  if (typeof code !== 'string') return false

  return nfCompile(code).sections[0]?.isDate === true
}
