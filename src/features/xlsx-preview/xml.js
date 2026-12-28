// A small XML reader for the OOXML parts of a workbook: elements, attributes, text, entities, CDATA. Element and attribute names are kept by their local name
// (a `x:c` element is `c`; an `r:id` attribute is reachable as `id` and as `r:id`). No DTDs, no external entities, no network: anything else is skipped.

const XX_ENT = { amp: '&', apos: "'", gt: '>', lt: '<', quot: '"' }

export function xmlUnescape(s) {
  if (s.indexOf('&') < 0) return s

  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (all, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)

      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''
    }

    return XX_ENT[e] ?? all
  })
}

const xxLocal = name => {
  const i = name.indexOf(':')

  return i < 0 ? name : name.slice(i + 1)
}

/** Parse XML text into {name, attrs, children, text}; `children` holds elements only, `text` the element's own direct character data. With `maxNodes`, parsing
 *  stops after that many elements and the root says `truncated: true` (a huge part never builds an unbounded tree). */
export function parseXml(src, { maxNodes = Infinity } = {}) {
  const root = { attrs: {}, children: [], name: '#root', text: '', truncated: false }
  let nodes = 0
  const stack = [root]
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>[]*(?:\[[\s\S]*?\])?\s*>|<\/([^\s>]+)\s*>|<([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g
  const attrRe = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let m

  while ((m = re.exec(src))) {
    const top = stack[stack.length - 1]

    if (m[1] !== undefined) {
      top.text += m[1]
    } else if (m[2] !== undefined) {
      const local = xxLocal(m[2])

      // close up to the matching element (tolerates stray closers)
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].name === local) {
          stack.length = i
          break
        }
      }
    } else if (m[3] !== undefined) {
      const attrs = {}
      let a

      attrRe.lastIndex = 0

      while ((a = attrRe.exec(m[4] || ''))) {
        const v = xmlUnescape(a[2] ?? a[3] ?? '')

        attrs[a[1]] = v

        if (!(xxLocal(a[1]) in attrs)) attrs[xxLocal(a[1])] = v
      }

      if (++nodes > maxNodes) {
        root.truncated = true
        break
      }

      const el = { attrs, children: [], name: xxLocal(m[3]), text: '' }

      top.children.push(el)

      if (!m[5]) stack.push(el)
    } else if (m[6] !== undefined) {
      if (stack.length > 1) top.text += xmlUnescape(m[6])
    }
  }

  return root
}

export const xkids = (el, name) => (el ? el.children.filter(c => c.name === name) : [])
export const xkid = (el, name) => (el ? el.children.find(c => c.name === name) ?? null : null)

/** Every descendant element with this name, depth-first. */
export function xall(el, name, out = []) {
  if (!el) return out

  for (const c of el.children) {
    if (c.name === name) out.push(c)
    xall(c, name, out)
  }

  return out
}
