// Second opinion on number formatting: every common format code x a deterministic grid of values through our formatter and SheetJS's (SSF, test-only
// vendored copy in tests/vendor). Whitespace is layout (padding, fills), so it is collapsed before comparing. Any difference fails the test unless it is one
// of the KNOWN cases below, where Excel's own behaviour was checked and ours matches Excel while SSF does not.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { BUILTIN_FORMATS, formatValue } from '../../src/features/xlsx-preview/numfmt.js'
import { SSF } from '../vendor/sheetjs-0.20.3/xlsx.mjs'

const FORMATS = [...new Set([
  // fractions (# ?/?) are left out: SSF picks a different approximation than ours and neither is checked against Excel yet; accounting files do not use them
  ...Object.values(BUILTIN_FORMATS).filter(f => f !== '@' && !f.includes('/?')),
  '0.0', '0.000', '0.0000', '#,##0.0', '#,##0.000', '0.0%', '0.000%', '$#,##0.00', '$#,##0', '#,##0.00;[Red](#,##0.00)', '#,##0.00;[Red]-#,##0.00',
  '$#,##0.00_);[Red]($#,##0.00)', '$#,##0_);($#,##0)', '#,##0;(#,##0);"-"', '#,##0.00;(#,##0.00);"-"', '#,##0,"K"', '#,##0.0,,"M"', '$#,##0,,"M"', '0.00E+00',
  '0.0E+0', 'mm/dd/yyyy', 'yyyy-mm-dd', 'mmm d, yyyy', 'mmmm yyyy', 'dd-mmm-yy', 'mmm-yyyy', 'ddd, mmm d', 'h:mm:ss AM/PM', 'yyyy-mm-dd hh:mm', '[h]:mm',
  '0%', '0.00%;[Red]-0.00%', '000000', '00000-0000', '(000) 000-0000', '000-00-0000', '0.00_);(0.00)', '#,##0.00_);[Red](#,##0.00)', '"Total: "#,##0.00', '#,##0.00" USD"', '[$$-409]#,##0.00'
])]

// deterministic values: accounting-sized amounts, cents, halves, dates, times, tiny and huge numbers, both signs
let seed = 1093
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
const VALUES = [0, 1, -1, 0.5, -0.5, 0.004, 0.005, 1.005, 2.675, 12.345, 999.995, 1234.5, -1234.5, 1234567.891, -48250.5, 0.1234, 1e9, -0.001, 100, 7 / 3,
  45291, 45291.75, 45626, 44927.999988, 61, 59, 1, 0.75]

for (let i = 0; i < 120; i++) {
  const mag = 10 ** Math.floor(rnd() * 9 - 2)
  const v = Math.round((rnd() - 0.4) * mag * 100) / 100

  VALUES.push(v, Math.round(rnd() * 50000 + 30000) + Math.round(rnd() * 86400) / 86400)
}

// shown decimals of a format's first section (mantissa decimals for E formats), and whether v sits on a tie there at 15 significant digits
const shownDecimals = f => (/\.([0#?]+)/.exec(f.split(';')[0].replace(/"[^"]*"/g, '')) ?? [, ''])[1].length
const tie15 = (f, v) => {
  if (isDate(f)) return false

  const sec = f.split(';')[0]
  let x = Math.abs(Number(v.toPrecision(15)))

  if (/E\+/i.test(sec)) {
    if (x === 0) return false

    const intPh = Math.max(1, (/^[^.E]*/i.exec(sec)[0].match(/[0#?]/g) ?? []).length)
    const e = Math.floor(Math.log10(x))

    x /= 10 ** (intPh > 1 ? Math.floor(e / intPh) * intPh : e)
  }

  if (sec.includes('%')) x *= 100
  x /= 1000 ** ((/[0#?](,+)(?![0#?])/.exec(sec) ?? [, ''])[1].length)

  const scaled = Number((x * 10 ** shownDecimals(f)).toPrecision(15))

  return Math.abs(scaled - Math.floor(scaled) - 0.5) < 1e-7
}
// the digits Excel shows for a tie: the 15-digit value rounded half away from zero at the shown precision, computed here, not taken from either formatter
const tieUp = (f, v) => {
  const sec = f.split(';')[0]
  let x = Math.abs(Number(v.toPrecision(15)))

  if (/E\+/i.test(sec)) {
    const intPh = Math.max(1, (/^[^.E]*/i.exec(sec)[0].match(/[0#?]/g) ?? []).length)
    const e = Math.floor(Math.log10(x))

    x /= 10 ** (intPh > 1 ? Math.floor(e / intPh) * intPh : e)
  }

  if (sec.includes('%')) x *= 100
  x /= 1000 ** ((/[0#?](,+)(?![0#?])/.exec(sec) ?? [, ''])[1].length)

  const d = shownDecimals(f)
  const up = Math.floor(Number((x * 10 ** d).toPrecision(15)) + 0.5)

  return String(up)
}
const digitsOf = s => {
  const m = s.split('E')[0].replace(/\D/g, '').replace(/^0+(?=\d)/, '')

  return m
}
const norm = s => String(s).replace(/\s+/g, ' ').trim()
const isDate = f => /(^|[^"\\])[ymdhs]/i.test(f.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, ''))
// Excel shows these as below (checked against Excel); SSF differs, ours matches Excel.
const KNOWN = [
  // Excel rounds what it shows from the value at 15 significant digits, half away from zero: 1.005 -> 1.01, 5.35 -> 5.4, -28.35 -> -28.4 (SSF rounds the
  // binary value: 1.00, 5.3, -28.3). Only an exact tie at the shown precision, and only when the two outputs differ by one in the last shown digit, ours up.
  { why: '15-digit rounding', when: (f, v, ours, ssf) => !(f in MASKS) && tie15(f, v) && oneUp(ours, ssf) && digitsOf(ours) === tieUp(f, v) },
  // Excel fills a date or time it cannot show (negative, or past 31 Dec 9999) with #### (SSF: empty)
  { why: 'date out of range', when: (f, v, ours, ssf) => (v < 0 || v >= 2958466) && isDate(f) && ours === '#######' && ssf === '' },
  // Excel's engineering notation carries into the next group (SSF: 1000.E+0): the one case in the grid, pinned
  { why: 'engineering notation', when: (f, v, ours) => f === '##0.0E+0' && v === 999.995 && ours === '1.0E+3' },
  // patterned whole numbers: ours must equal an independent lay-out (sign, rounded digits, overflow in front); SSF drops the minus and the overflow
  { why: 'patterned mask', when: (f, v, ours) => f in MASKS && ours === MASKS[f](v) },
  // a negative value that rounds to zero keeps its minus in Excel (-0.00); SSF drops it for some codes: ours is exactly "-" + SSF's zero
  { why: 'negative zero', when: (f, v, ours, ssf) => v < 0 && !isDate(f) && ours === `-${ssf}` && /0/.test(ssf) && !/[1-9]/.test(ssf) && f.split(';').length < 2 }
]

// an independent lay-out of a whole number into a fixed mask
const lay = mask => v => {
  const digits = String(Math.round(Math.abs(v) * (1 + 1e-15)))
  const slots = mask.replace(/[^0]/g, '').length
  const padded = digits.padStart(slots, '0')
  let k = padded.length - slots
  let out = padded.slice(0, k)

  for (const ch of mask) out += ch === '0' ? padded[k++] : ch

  return (v < 0 ? '-' : '') + out
}
const MASKS = { '(000) 000-0000': lay('(000) 000-0000'), '000-00-0000': lay('000-00-0000'), '00000-0000': lay('00000-0000') }
// the two outputs have the same shape and ours is one more in its last digit (a tie rounded up instead of down)
const oneUp = (ours, ssf) => {
  // SSF may also lose the sign of a negative tie it rounded to zero (-0.5 with "0": ours -1, SSF 0)
  if (ours.startsWith('-') && !ssf.startsWith('-') && !/[1-9]/.test(ssf)) ours = ours.slice(1)

  const [om, oe = ''] = ours.split('E')
  const [sm, se = ''] = ssf.split('E')

  if (oe !== se || om.replace(/\d/g, '0') !== sm.replace(/\d/g, '0')) return false

  const a = om.replace(/\D/g, '')
  const b = sm.replace(/\D/g, '')

  return a.length >= 1 && BigInt(a) - BigInt(b) === 1n
}


test('the KNOWN rules reject wrong output (they excuse only the exact Excel behaviour, never a bad value)', () => {
  const accepts = (f, v, ours, ssf) => KNOWN.some(rule => rule.when(f, v, norm(ours), norm(ssf)))

  assert.equal(accepts('m/d/yyyy', -0.5, 'BAD', ''), false)
  assert.equal(accepts('0%', 0.5, 'BAD', '50%'), false)
  assert.equal(accepts('0.00', 1.005, 'BAD', '1.00'), false)
  assert.equal(accepts('0.00', 1.005, '1.02', '1.00'), false)
  assert.equal(accepts('##0.0E+0', 999.995, 'BAD', '1000.E+0'), false)
  assert.equal(accepts('(000) 000-0000', -1, '9999999999', '-(00) 000-0001'), false)
  assert.equal(accepts('00000-0000', 1e9, '999999-0000', '00000-0000'), false)
  assert.equal(accepts('m/d/yyyy', -1, '-', ''), false)
  assert.equal(accepts('0', 1234.5, '1236', '1235'), false)
  assert.equal(accepts('0.00', 2.675, '2.69', '2.68'), false)
  assert.equal(accepts('00000-0000', 1234.5, '00000-1236', '00000-1235'), false)
  assert.equal(accepts('0.00', 1.005, '1.01', '1.00'), true)
  assert.equal(accepts('00000-0000', 1e9, '100000-0000', '00000-0000'), true)
})

test('number formats agree with SheetJS (SSF) on a grid of formats x values, apart from known cases where Excel differs from SSF', () => {
  const unexplained = []
  const known = {}
  let compared = 0

  for (const f of FORMATS) {
    for (const v of VALUES) {
      let ssf

      try {
        ssf = SSF.format(f, v)
      } catch {
        continue
      }

      const ours = formatValue(v, f).text

      compared++
      if (norm(ours) === norm(ssf)) continue

      const k = KNOWN.find(rule => rule.when(f, v, norm(ours), norm(ssf)))

      if (k) known[k.why] = (known[k.why] ?? 0) + 1
      else unexplained.push(`${JSON.stringify(f)} ${v}: ours=${JSON.stringify(ours)} ssf=${JSON.stringify(ssf)}`)
    }
  }

  console.log(`compared ${compared}; known differences ${JSON.stringify(known)}`)
  assert.ok(compared > 10000, `compared only ${compared}`)
  assert.deepEqual(unexplained.slice(0, 40), [], `${unexplained.length} unexplained differences`)
})
