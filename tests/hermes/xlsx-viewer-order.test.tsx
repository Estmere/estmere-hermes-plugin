// The viewer's ordering rules, in jsdom inside the same Desktop checkout (`sh scripts/test-in-hermes.sh <checkout> xlsx-viewer-order.test.tsx`): the viewer
// module itself with workbooks whose sheet loads and file reads are held open, so the interleavings a person can cause (tab click during a refresh,
// refresh during a tab load) are played in a fixed order.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const base = process.env.ESTMERE_PLUGIN_REPO

if (!base) throw new Error('set ESTMERE_PLUGIN_REPO to the estmere-hermes-plugin checkout')

// the viewer and parser modules as one script (they import each other by relative path; this loads them from the plugin checkout as data: modules)
async function viewerModule() {
  const read = (f: string) => readFileSync(join(base!, 'src/features/xlsx-preview', f), 'utf8')
  const url = (src: string) => `data:text/javascript;base64,${Buffer.from(src).toString('base64')}`
  const zip = url(read('zip.js'))
  const xml = url(read('xml.js'))
  const numfmt = url(read('numfmt.js'))
  const workbook = url(read('workbook.js').replace("'./zip.js'", `'${zip}'`).replace("'./xml.js'", `'${xml}'`).replace("'./numfmt.js'", `'${numfmt}'`))
  const viewer = url(read('viewer.js').replace("'./workbook.js'", `'${workbook}'`).replace("'./numfmt.js'", `'${numfmt}'`))

  return import(/* @vite-ignore */ viewer)
}

const deferred = <T,>() => {
  let resolve!: (v: T) => void
  const promise = new Promise<T>(r => (resolve = r))

  return { promise, resolve }
}
const sheetWith = (a1: number) => ({ cellCount: 1, cells: new Map([['1,1', { f: null, kind: 'n', s: 0, v: a1 }]]), cols: [], defaultColWidth: 8.43, defaultRowHeight: 15, frozen: { cols: 0, rows: 0 }, gridLines: true, maxCol: 1, maxRow: 1, merges: [], missing: 0, rows: new Map(), styles: { xfs: [] }, truncated: false })
const tick = () => new Promise(r => setTimeout(r, 0))
const q = (sel: string) => document.querySelector<HTMLElement>(`[data-estmere-xlsx-viewer] ${sel}`)

afterEach(() => document.querySelector('[data-estmere-xlsx-viewer]')?.remove())

describe('viewer ordering', () => {
  it('an unchanged refresh during a tab load never leaves the previous sheet under the new tab', async () => {
    const { openViewer } = await viewerModule()
    const slowB = deferred<object>()
    const book = { date1904: false, notes: [], sheet: (i: number) => (i === 0 ? Promise.resolve(sheetWith(123)) : slowB.promise), sheets: [{ kind: 'worksheet', name: 'A', state: 'visible' }, { kind: 'worksheet', name: 'B', state: 'visible' }] }
    const revision = { readAt: 1, sha256: 'a'.repeat(64), size: 10 }
    const refreshRead = deferred<object>()
    let reads = 0
    const v = openViewer({ doc: document, download: async () => ({ note: '', ok: true }), load: () => (++reads === 1 ? Promise.resolve({ revision, workbook: book }) : refreshRead.promise), name: 'x.xlsx' })

    await v.ready
    expect(q('td[data-cell="A1"]')?.textContent).toBe('123')
    ;(q('[data-sheet="1"]') as HTMLButtonElement).click() // B starts loading
    ;(q('[data-xv="refresh"]') as HTMLButtonElement).click() // refresh starts
    refreshRead.resolve({ revision: { ...revision, readAt: 2 }, workbook: book }) // unchanged
    await tick()
    await tick()
    expect(q('[data-xv="revision"]')?.textContent).toMatch(/unchanged/)
    expect(q('td[data-cell="A1"]')).toBeNull() // still loading B: nothing of A is drawn under B's tab
    ;(q('[data-xv="next"]') as HTMLButtonElement).click()
    expect(q('td[data-cell="A1"]')).toBeNull()
    slowB.resolve(sheetWith(456))
    await tick()
    await tick()
    expect(q('[data-sheet="1"]')?.getAttribute('aria-selected')).toBe('true')
    expect(q('td[data-cell="A1"]')?.textContent).toBe('456')
  })

  it('a tab click during a refresh does not cancel the refresh: a new revision still lands and Refresh comes back', async () => {
    const { openViewer } = await viewerModule()
    const bookOf = (a: number, b: number) => ({ date1904: false, notes: [], sheet: (i: number) => Promise.resolve(sheetWith(i === 0 ? a : b)), sheets: [{ kind: 'worksheet', name: 'A', state: 'visible' }, { kind: 'worksheet', name: 'B', state: 'visible' }] })
    const refreshRead = deferred<object>()
    let reads = 0
    const v = openViewer({ doc: document, download: async () => ({ note: '', ok: true }), load: () => (++reads === 1 ? Promise.resolve({ revision: { readAt: 1, sha256: 'a'.repeat(64), size: 10 }, workbook: bookOf(1, 2) }) : refreshRead.promise), name: 'x.xlsx' })

    await v.ready
    ;(q('[data-xv="refresh"]') as HTMLButtonElement).click()
    ;(q('[data-sheet="1"]') as HTMLButtonElement).click()
    await tick()
    expect(q('td[data-cell="A1"]')?.textContent).toBe('2')
    refreshRead.resolve({ revision: { readAt: 2, sha256: 'b'.repeat(64), size: 11 }, workbook: bookOf(10, 20) })
    await tick()
    await tick()
    await tick()
    expect(q('[data-xv="revision"]')?.textContent).toMatch(/updated/)
    expect((q('[data-xv="refresh"]') as HTMLButtonElement).disabled).toBe(false)
    expect(q('td[data-cell="A1"]')?.textContent).toBe('20') // the new revision, on the tab the person picked
  })
})
