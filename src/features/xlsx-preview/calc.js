// Formulas saved without a result, calculated by the preview (0.1.29, RJ): only a small, exact subset, so a number is never guessed.
//   numbers, "text", TRUE/FALSE, A1 / $A$1 references and A1:B9 ranges on the SAME sheet; + - * / ^ % & = <> < > <= >= and parentheses;
//   SUM, AVERAGE, MIN, MAX, COUNT, ROUND, ABS, IF.
// Anything else (another sheet, a name, a whole column, any other function, an array formula, a circular reference, too much work) is not calculated: the
// cell keeps showing its formula. A calculated cell is marked `calc: true`; the file is never changed.
class CalcUnsupported extends Error {}
class CalcError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

const CALC_FUNCS = new Set(['SUM', 'AVERAGE', 'MIN', 'MAX', 'COUNT', 'ROUND', 'ABS', 'IF'])
const CALC_RANGE_CELLS = 200_000
const CALC_BUDGET = 2_000_000
const CALC_DEPTH = 400
const CALC_TEXT_MAX = 32_767
const CALC_PLAIN_NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/
const unsupported = () => {
  throw new CalcUnsupported()
}

function calcTokens(src) {
  const out = []
  const re = /\s+|(\d+(?:\.\d*)?(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|"((?:[^"]|"")*)"|(\$?[A-Za-z]{1,3}\$?\d{1,7})(?![\w(!.])|([A-Za-z][A-Za-z0-9.]*)\(|(TRUE|FALSE)(?![\w(])|(<=|>=|<>|[-+*/^&=<>%(),:])/iy
  let i = 0

  while (i < src.length) {
    re.lastIndex = i

    const m = re.exec(src)

    if (!m) unsupported() // a sheet name, a defined name, a whole column, an array constant…
    i = re.lastIndex
    if (m[1] !== undefined) out.push({ t: 'num', v: Number(m[1]) })
    else if (m[2] !== undefined) out.push({ t: 'str', v: m[2].replace(/""/g, '"') })
    else if (m[3] !== undefined) {
      const ref = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(m[3])
      let c = 0

      for (const ch of ref[1].toUpperCase()) c = c * 26 + (ch.charCodeAt(0) - 64)

      const r = Number(ref[2])

      // past Excel's grid (XFD1048576) it is a defined name, not a cell
      if (c < 1 || c > 16384 || r < 1 || r > 1048576) unsupported()
      out.push({ c, r, t: 'ref' })
    } else if (m[4] !== undefined) out.push({ t: 'fn', v: m[4].toUpperCase() })
    else if (m[5] !== undefined) out.push({ t: 'bool', v: m[5].toUpperCase() === 'TRUE' })
    else if (m[6] !== undefined) out.push({ t: 'op', v: m[6] })
  }

  return out
}

function calcParse(tokens) {
  let p = 0
  const peek = () => tokens[p]
  const isOp = (...ops) => peek()?.t === 'op' && ops.includes(peek().v)
  const take = () => tokens[p++]
  const expect = v => (isOp(v) ? take() : unsupported())
  const binary = (next, ops) => () => {
    let left = next()

    while (isOp(...ops)) {
      const op = take().v

      left = { a: left, b: next(), op, t: 'bin' }
    }

    return left
  }
  // Excel's order: comparison < & < + - < * / < ^ < unary minus < %
  const primary = () => {
    const tk = take()

    if (!tk) unsupported()
    if (tk.t === 'num' || tk.t === 'str' || tk.t === 'bool') return { t: 'lit', v: tk.v }
    if (tk.t === 'ref') {
      if (isOp(':')) {
        take()

        const end = take()

        if (end?.t !== 'ref') unsupported()

        return { c1: Math.min(tk.c, end.c), c2: Math.max(tk.c, end.c), r1: Math.min(tk.r, end.r), r2: Math.max(tk.r, end.r), t: 'range' }
      }

      return { c: tk.c, r: tk.r, t: 'ref' }
    }

    if (tk.t === 'fn') {
      if (!CALC_FUNCS.has(tk.v)) unsupported()

      const args = []

      if (!isOp(')')) {
        do {
          if (isOp(',')) {
            take()
            args.push({ t: 'empty' })
            continue
          }

          args.push(expr())
        } while (isOp(',') && take())
      }

      expect(')')

      return { args, fn: tk.v, t: 'call' }
    }

    if (tk.t === 'op' && tk.v === '(') {
      const e = expr()

      expect(')')

      return e
    }

    return unsupported()
  }
  const postfix = () => {
    let e = primary()

    while (isOp('%')) {
      take()
      e = { e, t: 'pct' }
    }

    return e
  }
  const unary = () => {
    if (isOp('-', '+')) {
      const neg = take().v === '-'

      return { e: unary(), neg, t: 'un' }
    }

    return postfix()
  }
  const power = binary(unary, ['^'])
  const term = binary(power, ['*', '/'])
  const additive = binary(term, ['+', '-'])
  const concat = binary(additive, ['&'])
  const expr = binary(concat, ['=', '<>', '<', '>', '<=', '>='])


  const tree = expr()

  if (p !== tokens.length) unsupported()

  return tree
}

const calcNum = v => {
  if (v === null) return 0
  if (typeof v === 'number') return v
  if (typeof v === 'boolean') return v ? 1 : 0

  const s = String(v).trim()

  if (CALC_PLAIN_NUMBER.test(s)) {
    const n = Number(s)

    if (!Number.isFinite(n)) throw new CalcError('#VALUE!')

    return n
  }
  // text Excel might read as a number in some locale or format (20%, $5, 1,000, a date): not guessed
  if (/\d/.test(s)) unsupported()
  throw new CalcError('#VALUE!')
}
// every intermediate number stays finite, as in Excel: an overflow is #NUM! before anything downstream uses it
const calcFinite = n => {
  if (!Number.isFinite(n)) throw new CalcError('#NUM!')

  return n
}
const calcIsNumberText = v => typeof v === 'string' && CALC_PLAIN_NUMBER.test(v.trim()) && Number.isFinite(Number(v.trim()))
// a number turned into text by a formula: up to 15 significant digits, as Excel does; a size that Excel would write in E notation is not guessed
function calcNumText(n) {
  if (n === 0) return '0'
  if (Math.abs(n) >= 1e15 || Math.abs(n) < 1e-9) unsupported()

  let t = n.toPrecision(15)

  if (/e/i.test(t)) unsupported()
  if (t.includes('.')) t = t.replace(/0+$/, '').replace(/\.$/, '')

  return t
}
const calcText = v => (v === null ? '' : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : typeof v === 'number' ? calcNumText(v) : String(v))
// Excel compares numbers at 15 significant digits (0.1+0.2 equals 0.3)
const calc15 = n => (n === 0 ? 0 : Number(n.toPrecision(15)))
const calcRank = v => (typeof v === 'number' ? 1 : typeof v === 'string' ? 2 : 3)

function calcCompare(a, b, op) {
  // an empty cell compares as 0 with a number, "" with text, FALSE with a boolean
  if (a === null) a = typeof b === 'string' ? '' : typeof b === 'boolean' ? false : 0
  if (b === null) b = typeof a === 'string' ? '' : typeof a === 'boolean' ? false : 0

  let d

  if (calcRank(a) !== calcRank(b)) d = calcRank(a) - calcRank(b)
  else if (typeof a === 'string') {
    const x = a.toLowerCase()
    const y = b.toLowerCase()

    d = x < y ? -1 : x > y ? 1 : 0
  } else d = calc15(Number(a)) - calc15(Number(b))

  return { '<': d < 0, '<=': d <= 0, '<>': d !== 0, '=': d === 0, '>': d > 0, '>=': d >= 0 }[op]
}

function calcRound(x, d) {
  const digits = Math.trunc(d)
  const f = 10 ** Math.abs(digits)
  const scaled = digits >= 0 ? Math.abs(x) * f : Math.abs(x) / f
  const r = Math.round(Number(scaled.toPrecision(15)))

  return Math.sign(x) * (digits >= 0 ? r / f : r * f)
}

/**
 * Calculate the formula cells of one parsed sheet that were saved without a result (kind 'missing'). Each calculated cell becomes a normal value cell with
 * `calc: true` (an error result becomes kind 'e'); the rest stay 'missing'. Returns {calculated, left}.
 */
export function calculateMissing(sheet) {
  const cells = sheet?.cells

  // a sheet cut at the cell cap: a reference past the cut would read as empty, so nothing is calculated
  if (!cells || !sheet.missing || sheet.truncated) return { calculated: 0, left: sheet?.missing ?? 0 }

  const done = new Map() // key -> {kind, v} | null (cannot calculate)
  const active = new Set()
  let budget = CALC_BUDGET

  const valueAt = (r, c, depth) => {
    if (--budget < 0) unsupported()

    const key = `${r},${c}`
    const cell = cells.get(key)

    if (!cell || cell.kind === 'blank') return null
    if (cell.kind === 'n' || cell.kind === 's' || cell.kind === 'b') return cell.v
    if (cell.kind === 'e') throw new CalcError(String(cell.v))
    if (cell.kind !== 'missing') unsupported()

    const got = result(key, cell, depth + 1)

    if (!got) unsupported()
    if (got.kind === 'e') throw new CalcError(got.v)

    return got.v
  }

  const each = (node, depth, fn, skipErrors = false) => {
    const at = (r, c) => {
      if (!skipErrors) return valueAt(r, c, depth)

      try {
        return valueAt(r, c, depth)
      } catch (error) {
        if (error instanceof CalcError) return null
        throw error
      }
    }

    // the values a function argument contributes: a range gives its cells (numbers only count, as in Excel), a scalar gives itself
    if (node.t === 'range') {
      const area = (node.r2 - node.r1 + 1) * (node.c2 - node.c1 + 1)

      if (area > CALC_RANGE_CELLS) unsupported()

      for (let r = node.r1; r <= node.r2; r++) for (let c = node.c1; c <= node.c2; c++) {
        const v = at(r, c)

        if (typeof v === 'number') fn(v)
      }

      return
    }

    if (node.t === 'ref') {
      const v = at(node.r, node.c)

      if (typeof v === 'number') fn(v)

      return
    }

    if (node.t === 'empty') return

    if (skipErrors) {
      // COUNT: a direct number, logical or number-text counts; other text and errors are skipped
      let v

      try {
        v = ev(node, depth)
      } catch (error) {
        if (error instanceof CalcError) return
        throw error
      }

      if (typeof v === 'number' || typeof v === 'boolean' || calcIsNumberText(v)) fn(1)
      else if (typeof v === 'string' && /\d/.test(v)) unsupported()

      return
    }

    fn(calcNum(ev(node, depth)))
  }

  const ev = (node, depth) => {
    if (depth > CALC_DEPTH) unsupported()

    switch (node.t) {
      case 'lit':
        return node.v
      case 'empty':
        return null
      case 'ref':
        return valueAt(node.r, node.c, depth)
      case 'range':
        return unsupported() // a range outside a function (implicit intersection)
      case 'pct':
        return calcNum(ev(node.e, depth)) / 100 // (finite in, finite out)
      case 'un': {
        const v = calcNum(ev(node.e, depth))

        return node.neg ? -v : v
      }
      case 'bin': {
        const a = ev(node.a, depth)
        const b = ev(node.b, depth)

        if (node.op === '&') {
          const out = calcText(a) + calcText(b)

          budget -= out.length
          if (out.length > CALC_TEXT_MAX) throw new CalcError('#VALUE!')

          return out
        }
        if (['=', '<>', '<', '>', '<=', '>='].includes(node.op)) return calcCompare(a, b, node.op)

        const x = calcNum(a)
        const y = calcNum(b)

        let out

        if (node.op === '+') out = x + y
        else if (node.op === '-') out = x - y
        else if (node.op === '*') out = x * y
        else if (node.op === '/') {
          if (y === 0) throw new CalcError('#DIV/0!')
          out = x / y
        } else {
          if (x === 0 && y === 0) throw new CalcError('#NUM!')
          if (x === 0 && y < 0) throw new CalcError('#DIV/0!')
          out = x ** y
        }

        if (!Number.isFinite(out)) throw new CalcError('#NUM!')

        return out
      }
      case 'call': {
        const { args, fn } = node

        if (fn === 'IF') {
          if (args.length < 2 || args.length > 3) unsupported()

          const cond = ev(args[0], depth)

          let truth

          if (typeof cond === 'string') {
            if (!/^(true|false)$/i.test(cond.trim())) throw new CalcError('#VALUE!')
            truth = cond.trim().toLowerCase() === 'true'
          } else truth = calcNum(cond) !== 0

          const pick = truth ? args[1] : args[2]

          if (!pick) return false

          const v = ev(pick, depth)

          return v === null && pick.t === 'empty' ? 0 : v
        }

        if (fn === 'ABS') {
          if (args.length !== 1) unsupported()

          return Math.abs(calcNum(ev(args[0], depth)))  // (finite in, finite out)
        }

        if (fn === 'ROUND') {
          if (args.length !== 2) unsupported()

          return calcFinite(calcRound(calcNum(ev(args[0], depth)), calcNum(ev(args[1], depth))))
        }

        if (!args.length) unsupported()

        const nums = []

        for (const a of args) each(a, depth, v => nums.push(v), fn === 'COUNT')
        if (fn === 'SUM') return calcFinite(nums.reduce((s, v) => s + v, 0))
        if (fn === 'COUNT') return nums.length
        if (fn === 'AVERAGE') {
          if (!nums.length) throw new CalcError('#DIV/0!')

          return calcFinite(nums.reduce((s, v) => s + v, 0) / nums.length)
        }

        if (fn === 'MIN') return nums.length ? Math.min(...nums) : 0
        if (fn === 'MAX') return nums.length ? Math.max(...nums) : 0

        return unsupported()
      }
      default:
        return unsupported()
    }
  }

  function result(key, cell, depth) {
    if (done.has(key)) return done.get(key)
    if (active.has(key)) unsupported() // circular

    active.add(key)

    let out = null

    try {
      const f = String(cell.f ?? '')

      if (!f.startsWith('=')) unsupported()

      const v = ev(calcParse(calcTokens(f.slice(1))), depth)

      if (typeof v === 'number' && !Number.isFinite(v)) throw new CalcError('#NUM!')
      out = v === null ? { kind: 'n', v: 0 } : typeof v === 'number' ? { kind: 'n', v } : typeof v === 'boolean' ? { kind: 'b', v } : { kind: 's', v: String(v) }
    } catch (error) {
      if (error instanceof CalcError) out = { kind: 'e', v: error.code }
      else if (error instanceof CalcUnsupported || error instanceof RangeError) out = null
      else throw error
    } finally {
      active.delete(key)
    }

    done.set(key, out)

    return out
  }

  let calculated = 0

  for (const [key, cell] of cells) {
    if (cell.kind !== 'missing') continue

    const got = result(key, cell, 0)

    if (got) calculated++
  }

  for (const [key, got] of done) {
    if (!got) continue

    const cell = cells.get(key)

    if (cell?.kind === 'missing') cells.set(key, { ...cell, calc: true, kind: got.kind, v: got.v })
  }

  sheet.missing -= calculated
  sheet.calculated = calculated

  return { calculated, left: sheet.missing }
}
