// The Double card as the Desktop draws it (DoubleCardView through a static React stand-in, as card-view.test.mjs does for the QuickBooks card).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { createNameBook, learnFrom, parseDoubleApproval } from '../../src/features/double-cards/model.js'

const here = dirname(fileURLToPath(import.meta.url))
const src = join(here, '../../src/features/double-cards')
const shim = `export const createElement = (type, props, ...children) => ({ type, props: { ...(props || {}), children: children.flat(Infinity) } })
export const useState = init => [typeof init === 'function' ? init() : init, () => {}]
export const useEffect = () => {}
export const useSyncExternalStore = (_s, snap) => snap()`
const asUrl = text => `data:text/javascript;base64,${Buffer.from(text).toString('base64')}`
const ui = await import(asUrl(`${readFileSync(join(src, 'ui.js'), 'utf8')
  .replace("from 'react'", `from '${asUrl(shim)}'`)
  .replace("from './model.js'", `from '${pathToFileURL(join(src, 'model.js')).href}'`)}\nexport { DoubleCardView as __view }`))

function walk(node, out = { nodes: [], text: [] }) {
  if (node === null || node === undefined || node === false || node === true) return out
  if (Array.isArray(node)) { node.forEach(n => walk(n, out)); return out }
  if (typeof node !== 'object') { out.text.push(String(node)); return out }
  if (typeof node.type === 'function') return walk(node.type(node.props), out)
  out.nodes.push(node)
  walk(node.props.children, out)
  return out
}

const fx = JSON.parse(readFileSync(join(here, '../fixtures/double/update_end_close.json'), 'utf8'))

function render(status = 'pending', { reads = true } = {}) {
  const book = createNameBook()

  if (reads) for (const e of fx.live) if (e.type === 'tool.complete') learnFrom(book, e.payload.name, e.payload.result)

  const call = parseDoubleApproval(fx.approval.command)
  const decided = []
  const store = {
    book,
    claim: () => () => {},
    decide: (id, choice) => (decided.push([id, choice]), Promise.resolve(true)),
    routeOf: () => ({ active: true }),
    snapshot: () => 1,
    statusOf: () => ({ kind: status }),
    subscribe: () => () => {}
  }
  const tree = walk(ui.__view({ item: { call, requestId: 'req-d1' }, sessionId: 'chat-1', store }))

  return { decided, tree }
}

describe('Double card view', () => {
  it('says what happens in words, shows before -> after with names, keeps the ids in a collapsed section, and has Approve / Reject', () => {
    const { decided, tree } = render()
    const text = tree.text.join(' ')

    assert.match(text, /Make Riley Owner the preparer and reviewer on Acme Painting LLC's November 2026 close in Double\./)
    assert.match(text, /Client: Acme Painting LLC · Month: November 2026/)

    const rows = tree.nodes.filter(n => n.props['data-double-change']).map(n => walk(n.props.children).text.join(' | '))

    assert.deepEqual(rows, ['Preparer | Erin Preparer | Riley Owner', 'Reviewer | Erin Preparer | Riley Owner'])

    const details = tree.nodes.find(n => n.type === 'details')

    assert.ok(details && !details.props.open, 'the raw ids are collapsed')
    const raw = walk(details.props.children.find(n => n.type === 'pre').props.children).text.join('')

    assert.match(raw, /"endCloseId": 3981219/)
    assert.doesNotMatch(text.replace(raw, ''), /31137|3981219/, 'no raw id outside the collapsed section')

    const approve = tree.nodes.find(n => n.props['data-action'] === 'approve')
    const reject = tree.nodes.find(n => n.props['data-action'] === 'reject')

    approve.props.onClick()
    reject.props.onClick()
    assert.deepEqual(decided, [['req-d1', 'once'], ['req-d1', 'deny']])
  })

  it('without reads the card is still drawn, with "(name not found)"; once answered the buttons go', () => {
    assert.match(render('pending', { reads: false }).tree.text.join(' '), /user 31137 \(name not found\)/)
    assert.equal(render('approved').tree.nodes.filter(n => n.props['data-action']).length, 0)
  })
})
