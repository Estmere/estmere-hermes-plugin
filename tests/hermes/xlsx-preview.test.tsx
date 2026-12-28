// Runs inside a Hermes Desktop checkout (v1.1.1, what RJ runs): `sh scripts/test-in-hermes.sh <hermes checkout> xlsx-preview.test.tsx`.
// The plugin is loaded through the app's REAL runtime loader; the workbook cards are the app's REAL `PreviewAttachment` (what a `MEDIA:` .xlsx renders as in a
// transcript); each chat's marker comes from the app's REAL `composer.top` slot (`ComposerTopSlot`, told its chat's session id). Only Electron's bridge
// (`window.hermesDesktop.api` / `saveGatewayFile`) is a fake that serves the synthetic workbooks per session, the way the backend's read route answers.
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { ComposerTopSlot } from '@/app/chat/composer/composer-top-slot'
import { PreviewAttachment } from '@/components/chat/preview-attachment'
import { $activeSessionId, $selectedStoredSessionId, setSessionOwnerHint } from '@/store/session'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { loadRuntimePlugin, unloadRuntimePlugin } from './runtime-loader'
import { routeBlobImportsToDataUrls } from './runtime-loader.test-helpers'

// Desktop's file-chip renderer (v1.1.1: directive-content.tsx; v0.23.4: directive-text.tsx)
const directiveModules = import.meta.glob(['/src/components/assistant-ui/directive-*.tsx', '!/src/components/assistant-ui/*.test.tsx'], { eager: true }) as Record<string, { DirectiveContent?: (p: { text: string }) => ReactNode }>
const DirectiveContent = Object.values(directiveModules).find(m => typeof m.DirectiveContent === 'function')!.DirectiveContent!

const base = process.env.ESTMERE_PLUGIN_REPO

if (!base) throw new Error('set ESTMERE_PLUGIN_REPO to the estmere-hermes-plugin checkout')

const source = readFileSync(join(base, 'plugin.js'), 'utf8')
const fx = (name: string) => readFileSync(join(base, 'tests/fixtures/xlsx', name))
const PATH = '/workspace/out/synthetic-close.xlsx'

// what each session's workspace holds (the same path in two sandboxed chats is two different files)
let files: Record<string, Record<string, Buffer>> = {}
const calls: Array<Record<string, unknown>> = []
const saves: Array<Record<string, unknown>> = []

function fakeBridge() {
  ;(window as unknown as { hermesDesktop: unknown }).hermesDesktop = {
    ...((window as unknown as { hermesDesktop?: object }).hermesDesktop ?? {}),
    api: async (req: { path: string; connectionId?: string; profile?: string }) => {
      calls.push(req)
      const url = new URL(`http://x${req.path}`)

      if (url.pathname !== '/api/fs/read-data-url') throw new Error(`HTTP 404: ${url.pathname}`)

      const sid = url.searchParams.get('session_id') ?? ''
      const bytes = files[sid]?.[url.searchParams.get('path') ?? '']

      if (!files[sid]) throw new Error('HTTP 404: Session not found')
      if (!bytes) throw new Error('HTTP 404: File not found')
      if (bytes.length > 26 * 1024 * 1024) throw new Error('HTTP 413: File too large')

      return { dataUrl: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${bytes.toString('base64')}` }
    },
    saveGatewayFile: async (req: Record<string, unknown>) => {
      saves.push(req)

      return { saved: true }
    }
  }
}

// a chat view as Desktop draws it: `[data-chat-surface]` around the transcript and (when mounted) the composer
function Chat({ id, path = PATH, composer = true }: { id: string; path?: string; composer?: boolean }) {
  return (
    <div data-chat-surface="" data-testid={`chat-${id}`}>
      <div className="transcript">
        <PreviewAttachment target={path} />
      </div>
      {composer ? (
        <div className="composer">
          <ComposerTopSlot sessionId={id} />
        </div>
      ) : null}
    </div>
  )
}

const ROUTE = { connectionId: 'conn-seat', profile: 'lead' }
const focus = (id: string) => {
  $activeSessionId.set(id)
  $selectedStoredSessionId.set(id)
}

const viewButton = async (chat: HTMLElement) => waitFor(() => {
  const b = chat.querySelector<HTMLButtonElement>('[data-estmere-xlsx-open]')

  expect(b).toBeTruthy()

  return b as HTMLButtonElement
})
const viewer = () => document.querySelector<HTMLElement>('[data-estmere-xlsx-viewer]')
const q = (sel: string) => viewer()?.querySelector<HTMLElement>(sel) ?? null

beforeAll(() => {
  stubMenuDomApis()
  stubResizeObserver()
})

beforeEach(async () => {
  routeBlobImportsToDataUrls()
  fakeBridge()
  calls.length = 0
  saves.length = 0
  files = { 'sess-A': { [PATH]: fx('synthetic-close.xlsx') }, 'sess-B': { [PATH]: fx('synthetic-macro.xlsm') } }
  // the app knows which connection and profile own these chats (as it does for every chat in its session list)
  setSessionOwnerHint('sess-A', ROUTE)
  setSessionOwnerHint('sess-B', ROUTE)
  focus('sess-A')
  expect(await loadRuntimePlugin(source, 'estmere test')).toBe('estmere')
})

afterEach(() => {
  viewer()?.remove()
  cleanup()
  unloadRuntimePlugin('estmere')
})

describe('xlsx preview in the real Desktop pieces', () => {
  it('one click on the card opens the chat\'s own workbook read-only: tabs, formats, formula bar, missing result, search, zoom, refresh, download', async () => {
    const { getByTestId } = render(<><Chat id="sess-A" /><Chat id="sess-B" /></>)
    const chatA = getByTestId('chat-sess-A')

    fireEvent.click(await viewButton(chatA))
    await waitFor(() => expect(q('[data-xv="revision"]')?.textContent).toMatch(/rev [0-9a-f]{12}/))
    await waitFor(() => expect(q('td[data-cell="B7"]')?.textContent).toBe('76,749.50'))

    // exactly one read, on chat A's own connection and profile, with chat A's session id
    expect(calls).toEqual([{ ...ROUTE, path: `/api/fs/read-data-url?path=${encodeURIComponent(PATH)}&session_id=sess-A` }])
    expect([...viewer()!.querySelectorAll('[role="tab"]')].map(t => t.textContent)).toEqual(['Close', 'Detail', 'Hidden calc · hidden'])
    expect(q('td[data-cell="A1"]')?.textContent).toBe('Synthetic Co. — November close')
    expect(q('td[data-cell="A1"]')?.getAttribute('colspan')).toBe('4')
    expect(q('td[data-cell="B4"]')?.textContent).toBe(' $125,000.00 ')
    expect(q('td[data-cell="B8"]')?.textContent).toBe('(1,234.50)')
    expect(q('td[data-cell="B8"]')?.style.color).toBe('rgb(255, 0, 0)')
    expect(q('td[data-cell="C7"]')?.classList.contains('xv-missing')).toBe(true)
    expect(q('td[data-cell="C7"]')?.textContent).toBe('=B7/B4') // a formula saved without a result shows its formula
    expect(q('[data-xv="notes"]')?.textContent).toMatch(/1 formula cell has no saved result/)
    expect(viewer()!.querySelector('tr[data-row="9"]')).toBeNull() // hidden row stays hidden

    fireEvent.click(q('td[data-cell="C7"]')!)
    expect(q('[data-xv="fx"]')?.textContent).toContain('=B7/B4')
    expect(q('[data-xv="fx"]')?.textContent).toContain('no saved result')
    fireEvent.click(q('td[data-cell="C6"]')!)
    expect(q('[data-xv="fx"]')?.textContent).toBe('=B6/$B$4   → 0.00%')

    fireEvent.input(q('[data-xv="search"]')!, { target: { value: 'margin' } })
    expect(q('[data-xv="hits"]')?.textContent).toBe('1 of 1')
    expect(q('td[data-cell="A7"]')?.classList.contains('xv-cur')).toBe(true)

    fireEvent.click(q('[data-xv="zoom-in"]')!)
    expect(q('[data-xv="zoom"]')?.textContent).toBe('110%')
    expect((q('table') as HTMLTableElement).style.zoom).toBe('1.1')

    fireEvent.click(viewer()!.querySelector('[data-sheet="1"]')!)
    await waitFor(() => expect(q('td[data-cell="B2"]')?.textContent).toBe('4'))

    // Refresh: unchanged, then changed on disk
    fireEvent.click(q('[data-xv="refresh"]')!)
    await waitFor(() => expect(q('[data-xv="revision"]')?.textContent).toMatch(/unchanged/))
    files['sess-A'][PATH] = fx('synthetic-wide.xlsx')
    fireEvent.click(q('[data-xv="refresh"]')!)
    await waitFor(() => expect(q('[data-xv="revision"]')?.textContent).toMatch(/updated/))
    expect(calls.length).toBe(3)
    expect(calls.every(c => String(c.path).endsWith('&session_id=sess-A'))).toBe(true)

    fireEvent.click(q('[data-xv="download"]')!)
    await waitFor(() => expect(saves).toEqual([{ ...ROUTE, path: PATH, sessionId: 'sess-A', suggestedName: 'synthetic-close.xlsx' }]))

    // the viewer's own title is never taken for a file card (no View button inside the viewer)
    await new Promise(r => setTimeout(r, 300))
    expect(viewer()!.querySelector('[data-estmere-xlsx-open]')).toBeNull()

    // nothing in the viewer writes, recalculates or links out
    expect(viewer()!.querySelector('a[href], iframe, script, input:not([type="search"]), [contenteditable="true"]')).toBeNull()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(viewer()).toBeNull()
  })

  it('isolation: the same path in another chat is that chat\'s file, and an unfocused chat is refused, not read', async () => {
    const { getByTestId } = render(<><Chat id="sess-A" /><Chat id="sess-B" /></>)

    // chat B is not focused: nothing is read
    fireEvent.click(await viewButton(getByTestId('chat-sess-B')))
    await waitFor(() => expect(q('[data-xv="message"]')?.textContent).toMatch(/Click inside that chat first/), { timeout: 6000 })
    expect(calls).toEqual([])
    fireEvent.click(q('[data-xv="close"]')!)

    // focus moves to B: B's own file (the macro workbook) through B's session
    act(() => focus('sess-B'))
    fireEvent.click(await viewButton(getByTestId('chat-sess-B')))
    await waitFor(() => expect(q('[data-xv="notes"]')?.textContent).toMatch(/contains macros\. They are not run here/))
    expect(calls).toEqual([{ ...ROUTE, path: `/api/fs/read-data-url?path=${encodeURIComponent(PATH)}&session_id=sess-B` }])
  })

  it('fallbacks: not a workbook, damaged, too large, gone: a sentence and Download still offered', async () => {
    const cases: Array<[string, Buffer | null, RegExp]> = [
      ['/workspace/out/notes.xlsx', fx('bad-not-zip.xlsx'), /not a workbook/],
      ['/workspace/out/half.xlsx', fx('bad-truncated.xlsx'), /not a workbook/],
      ['/workspace/out/word.xlsx', fx('bad-docx.xlsx'), /Office document, not a workbook/],
      ['/workspace/out/huge.xlsx', Buffer.alloc(27 * 1024 * 1024), /too large to preview/],
      ['/workspace/out/gone.xlsx', null, /no longer in the chat's workspace/]
    ]

    for (const [path, bytes, want] of cases) {
      if (bytes) files['sess-A'][path] = bytes

      const { getByTestId, unmount } = render(<Chat id="sess-A" path={path} />)

      fireEvent.click(await viewButton(getByTestId('chat-sess-A')))
      await waitFor(() => expect(q('[data-xv="message"]')?.textContent).toMatch(want))
      expect(q('[data-xv="message"]')?.textContent).toMatch(/Download the original/)
      fireEvent.click(q('[data-xv="download"]')!)
      await waitFor(() => expect(saves.at(-1)).toEqual({ ...ROUTE, path, sessionId: 'sess-A', suggestedName: path.split('/').pop() }))
      fireEvent.click(q('[data-xv="close"]')!)
      unmount()
    }

    // the zip bomb opens the book, then stops on the sheet with a sentence
    files['sess-A']['/workspace/out/bomb.xlsx'] = fx('bomb.xlsx')

    const { getByTestId } = render(<Chat id="sess-A" path="/workspace/out/bomb.xlsx" />)

    fireEvent.click(await viewButton(getByTestId('chat-sess-A')))
    await waitFor(() => expect(q('[data-xv="message"]')?.textContent).toMatch(/more than this preview can hold/))
  })

  it('a chat view without its composer marker is refused, never given its neighbour\'s session; nor is a chat whose owner the app has not resolved', async () => {
    files['sess-C'] = { [PATH]: fx('synthetic-close.xlsx') }

    const { getByTestId } = render(<><Chat composer={false} id="sess-A" /><Chat id="sess-B" /><Chat id="sess-C" path="/workspace/out/synthetic-close.xlsx" /></>)

    fireEvent.click(await viewButton(getByTestId('chat-sess-A')))
    await waitFor(() => expect(q('[data-xv="message"]')?.textContent).toMatch(/Which chat this file belongs to is not clear/), { timeout: 6000 })
    fireEvent.click(q('[data-xv="close"]')!)

    act(() => focus('sess-C')) // no owner hint for sess-C
    fireEvent.click(await viewButton(getByTestId('chat-sess-C')))
    await waitFor(() => expect(q('[data-xv="message"]')?.textContent).toMatch(/its server is not known yet/), { timeout: 6000 })
    expect(calls).toEqual([])
  })

  it('Refresh re-checks focus: after focus moves to another chat, the open viewer reads nothing', async () => {
    const { getByTestId } = render(<><Chat id="sess-A" /><Chat id="sess-B" /></>)

    fireEvent.click(await viewButton(getByTestId('chat-sess-A')))
    await waitFor(() => expect(q('td[data-cell="B7"]')?.textContent).toBe('76,749.50'))
    act(() => focus('sess-B'))
    fireEvent.click(q('[data-xv="refresh"]')!)
    await waitFor(() => expect(q('[data-xv="revision"]')?.textContent).toMatch(/refresh failed/), { timeout: 6000 })
    expect(q('[data-xv="notes"]')?.textContent).toMatch(/Click inside that chat first/)
    expect(calls.length).toBe(1)
  })

  it('a CSV card opens the same read-only viewer: values exactly as saved, chat-scoped read, Download', async () => {
    const CSV = '/workspace/out/ledger.csv'

    files['sess-A'][CSV] = fx('synthetic.csv')

    const { getByTestId } = render(<Chat id="sess-A" path={CSV} />)

    fireEvent.click(await viewButton(getByTestId('chat-sess-A')))
    await waitFor(() => expect(q('td[data-cell="D2"]')?.textContent).toBe('007'))
    expect(q('td[data-cell="B2"]')?.textContent).toBe('125,000.00')
    expect(q('td[data-cell="D3"]')?.textContent).toBe('=SUM(A1:A2)')
    expect(q('td[data-cell="B4"]')?.style.textAlign).toBe('right')
    expect(q('[data-xv="notes"]')?.textContent).toMatch(/comma-separated/)
    expect([...viewer()!.querySelectorAll('[role="tab"]')].map(t => t.textContent)).toEqual(['ledger.csv'])
    expect(calls).toEqual([{ ...ROUTE, path: `/api/fs/read-data-url?path=${encodeURIComponent(CSV)}&session_id=sess-A` }])
    fireEvent.click(q('[data-xv="download"]')!)
    await waitFor(() => expect(saves).toEqual([{ ...ROUTE, path: CSV, sessionId: 'sess-A', suggestedName: 'ledger.csv' }]))
  })

  it('arrow keys, Tab, Enter, Home/End and Ctrl+Home move the selected cell, skipping hidden rows; typing in search is left alone', async () => {
    const { getByTestId } = render(<Chat id="sess-A" />)

    fireEvent.click(await viewButton(getByTestId('chat-sess-A')))
    await waitFor(() => expect(q('td[data-cell="B7"]')?.textContent).toBe('76,749.50'))
    await new Promise(r => setTimeout(r, 20))
    expect(document.activeElement).toBe(q('[data-xv="grid"]')) // the grid has focus when the viewer opens

    const key = (k: string, extra: Record<string, unknown> = {}) => fireEvent.keyDown(document.activeElement ?? document.body, { key: k, ...extra })
    const sel = () => q('[data-xv="addr"]')?.textContent

    key('ArrowDown')
    expect(sel()).toBe('A2')
    key('ArrowRight')
    key('ArrowRight')
    expect(sel()).toBe('C2')
    expect(q('td.xv-sel')?.getAttribute('data-cell')).toBe('C2')
    key('Tab')
    expect(sel()).toBe('D2')
    key('Tab', { shiftKey: true })
    expect(sel()).toBe('C2')
    fireEvent.click(q('td[data-cell="A8"]')!)
    key('ArrowDown') // row 9 is hidden
    expect(sel()).toBe('A8')
    key('Home', { ctrlKey: true })
    expect(sel()).toBe('A1')
    key('End')
    expect(sel()).toBe('F1')
    key('Enter')
    expect(sel()).toBe('F2')
    expect(q('[data-xv="fx"]')).toBeTruthy()

    // merged A1:D1: moving right from it leaves from its far edge; a jump onto a covered cell selects the range's top-left
    key('Home', { ctrlKey: true })
    key('ArrowRight')
    expect(sel()).toBe('E1')
    fireEvent.click(q('td[data-cell="C2"]')!)
    key('ArrowUp', { ctrlKey: true })
    expect(sel()).toBe('A1')
    expect(q('td.xv-sel')?.getAttribute('data-cell')).toBe('A1')

    const search = q('[data-xv="search"]') as HTMLInputElement

    search.focus()
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(sel()).toBe('A1')
  })

  it('a chat whose marker appears a moment after the click still opens (no "which chat" refusal)', async () => {
    const view = render(<Chat composer={false} id="sess-A" />)

    fireEvent.click(await viewButton(view.getByTestId('chat-sess-A')))
    await new Promise(r => setTimeout(r, 400))
    view.rerender(<Chat id="sess-A" />)
    await waitFor(() => expect(q('td[data-cell="B7"]')?.textContent).toBe('76,749.50'), { timeout: 5000 })
    expect(calls.length).toBe(1)
  })

  it('after the row pager turns the page, arrows continue from that page', async () => {
    const WIDE = '/workspace/out/wide.xlsx'

    files['sess-A'][WIDE] = fx('synthetic-wide.xlsx')

    const { getByTestId } = render(<Chat id="sess-A" path={WIDE} />)

    fireEvent.click(await viewButton(getByTestId('chat-sess-A')))
    await waitFor(() => expect(q('[data-xv="page-next"]')).toBeTruthy())
    fireEvent.click(q('[data-xv="page-next"]')!)
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'ArrowDown' })
    expect(q('[data-xv="addr"]')?.textContent).toBe('A502')
    expect(q('[data-xv="rows"]')?.textContent).toMatch(/^Rows 501/)
  })

  it('a card reused for the same path in another chat while the viewer waits is refused, never read through the other chat', async () => {
    const view = render(<Chat composer={false} id="sess-A" />)

    fireEvent.click(await viewButton(view.getByTestId('chat-sess-A')))
    await new Promise(r => setTimeout(r, 300))
    act(() => focus('sess-B'))
    view.rerender(<Chat id="sess-B" />)
    await waitFor(() => expect(q('[data-xv="message"]')?.textContent).toMatch(/now in a different chat/), { timeout: 5000 })
    expect(calls).toEqual([])
  })

  it('columns keep their width (long text is cut, not widening the column), and can be dragged wider or fitted by double-click', async () => {
    const { getByTestId } = render(<Chat id="sess-A" />)

    fireEvent.click(await viewButton(getByTestId('chat-sess-A')))
    await waitFor(() => expect(q('td[data-cell="B7"]')?.textContent).toBe('76,749.50'))

    const table = q('table') as HTMLTableElement
    const colA = () => q('col[data-col="1"]') as HTMLElement
    const sum = () => [...viewer()!.querySelectorAll('col')].reduce((t, c) => t + parseInt((c as HTMLElement).style.width, 10), 0)

    expect(colA().style.width).toBe('187px') // the file's 26-character width
    expect(table.style.width).toBe(`${sum()}px`) // fixed layout: text never widens a column

    const grip = q('[data-xv-grip="1"]')!

    fireEvent.pointerDown(grip, { clientX: 100 })
    fireEvent.pointerMove(document, { clientX: 160 })
    fireEvent.pointerUp(document, { clientX: 160 })
    expect(colA().style.width).toBe('247px')
    expect(table.style.width).toBe(`${sum()}px`)

    // kept when the person comes back to the sheet
    fireEvent.click(viewer()!.querySelector('[data-sheet="1"]')!)
    await waitFor(() => expect(q('td[data-cell="B2"]')?.textContent).toBe('4'))
    fireEvent.click(viewer()!.querySelector('[data-sheet="0"]')!)
    await waitFor(() => expect(q('td[data-cell="B7"]')?.textContent).toBe('76,749.50'))
    expect(colA().style.width).toBe('247px')

    // double-click fits column A to its longest text on the page ("Rent & utilities", 16 chars; the merged title does not count)
    fireEvent.dblClick(q('[data-xv-grip="1"]')!)
    expect(colA().style.width).toBe(`${Math.round(16 * 7.5 + 12)}px`)
  })

  it('a file saved with "recalculate on open" marks its formula results as possibly out of date', async () => {
    const STALE = '/workspace/out/stale.xlsx'

    files['sess-A'][STALE] = fx('synthetic-stale.xlsx')

    const { getByTestId } = render(<Chat id="sess-A" path={STALE} />)

    fireEvent.click(await viewButton(getByTestId('chat-sess-A')))
    await waitFor(() => expect(q('td[data-cell="B7"]')?.textContent).toBe('76,749.50'))
    expect(q('td[data-cell="B7"]')?.classList.contains('xv-stale')).toBe(true)
    expect(q('td[data-cell="B4"]')?.classList.contains('xv-stale')).toBe(false)
    expect(q('[data-xv="notes"]')?.textContent).toMatch(/recalculate its formulas when opened/)
    fireEvent.click(q('td[data-cell="B7"]')!)
    expect(q('[data-xv="fx"]')?.textContent).toMatch(/may be out of date/)
  })

  it('an uploaded workbook in a sent message gets View: same chat-scoped read, never inside the chip', async () => {
    const UP = '/home/member/.hermes/attachments/upload-close.xlsx'

    files['sess-A'][UP] = fx('synthetic-close.xlsx')

    const { getByTestId } = render(
      <div data-chat-surface="" data-testid="chat-sess-A">
        <div data-slot="aui_user-message-attachments"><DirectiveContent text={`@file:${UP} @file:/home/member/.hermes/attachments/notes.pdf`} /></div>
        <ComposerTopSlot sessionId="sess-A" />
      </div>
    )
    const chat = getByTestId('chat-sess-A')
    const btn = await viewButton(chat)

    expect(chat.querySelectorAll('[data-estmere-xlsx-open]').length).toBe(1) // not on the PDF
    expect(btn.closest('[data-slot="aui_directive-chip"]')).toBeNull()
    expect(btn.previousElementSibling?.getAttribute('data-directive-id')).toBe(UP)
    fireEvent.click(btn)
    await waitFor(() => expect(q('td[data-cell="B7"]')?.textContent).toBe('76,749.50'))
    expect(calls).toEqual([{ ...ROUTE, path: `/api/fs/read-data-url?path=${encodeURIComponent(UP)}&session_id=sess-A` }])
  })

  it('a column also resizes from the right edge of any cell (the header row can sit under Desktop\'s window-drag band)', async () => {
    const { getByTestId } = render(<Chat id="sess-A" />)

    fireEvent.click(await viewButton(getByTestId('chat-sess-A')))
    await waitFor(() => expect(q('td[data-cell="B7"]')?.textContent).toBe('76,749.50'))

    const colB = () => parseInt((q('col[data-col="2"]') as HTMLElement).style.width, 10)
    const start = colB()
    const td = q('td[data-cell="B5"]')!

    td.getBoundingClientRect = () => ({ bottom: 120, height: 20, left: 200, right: 300, top: 100, width: 100, x: 200, y: 100, toJSON: () => ({}) }) as DOMRect

    // away from the edge: no resize cursor, a press selects the cell as usual
    fireEvent.pointerMove(td, { clientX: 250 })
    expect((q('[data-xv="grid"]') as HTMLElement).style.cursor).toBe('')

    fireEvent.pointerMove(td, { clientX: 298 })
    expect((q('[data-xv="grid"]') as HTMLElement).style.cursor).toBe('col-resize')
    fireEvent.pointerDown(td, { button: 0, clientX: 298 })
    fireEvent.pointerMove(document, { buttons: 1, clientX: 348 })
    fireEvent.pointerUp(document, { clientX: 348 })
    expect(colB()).toBe(start + 50)
    fireEvent.click(td) // the click that ends the drag does not select the cell
    expect(q('[data-xv="addr"]')?.textContent).not.toBe('B5')
    // an immediate, independent press and click elsewhere selects
    fireEvent.pointerDown(q('td[data-cell="A4"]')!, { button: 0, clientX: 10 })
    fireEvent.click(q('td[data-cell="A4"]')!)
    expect(q('[data-xv="addr"]')?.textContent).toBe('A4')

    // double-click on the edge fits the column
    fireEvent.dblClick(td, { clientX: 298 })
    expect(colB()).not.toBe(start + 50)
  })

  it('several uploads in one file-only message: one named View per file, in order; a removed chip takes its View with it', async () => {
    const A = '/home/member/.hermes/attachments/a.xlsx'
    const B = '/home/member/.hermes/attachments/b.csv'

    files['sess-A'][A] = fx('synthetic-close.xlsx')
    files['sess-A'][B] = fx('synthetic.csv')

    const Msg = ({ refs }: { refs: string[] }) => (
      <div data-chat-surface="" data-testid="chat-sess-A">
        <button data-slot="edit" type="button"><DirectiveContent text={refs.map(r => `@file:${r}`).join(' ')} /></button>
        <ComposerTopSlot sessionId="sess-A" />
      </div>
    )
    const view = render(<Msg refs={[A, B]} />)
    const chat = view.getByTestId('chat-sess-A')

    await waitFor(() => expect(chat.querySelectorAll('[data-estmere-xlsx-open]').length).toBe(2))
    expect([...chat.querySelectorAll('[data-estmere-xlsx-open]')].map(b => b.textContent)).toEqual(['View a.xlsx', 'View b.csv'])
    expect(chat.querySelector('button[data-slot="edit"] [data-estmere-xlsx-open]')).toBeNull()

    view.rerender(<Msg refs={[A]} />)
    await waitFor(() => expect([...chat.querySelectorAll('[data-estmere-xlsx-open]')].map(b => b.textContent)).toEqual(['View a.xlsx']))
  })

  it('columns resize with a mouse drag (fallback path) and with Alt+arrow on the selected cell', async () => {
    const { getByTestId } = render(<Chat id="sess-A" />)

    fireEvent.click(await viewButton(getByTestId('chat-sess-A')))
    await waitFor(() => expect(q('td[data-cell="B7"]')?.textContent).toBe('76,749.50'))

    const colB = () => (q('col[data-col="2"]') as HTMLElement).style.width
    const start = parseInt(colB(), 10)

    fireEvent.mouseDown(q('[data-xv-grip="2"]')!, { button: 0, clientX: 300 })
    fireEvent.mouseMove(document, { buttons: 1, clientX: 340 })
    fireEvent.mouseUp(document, { clientX: 340 })
    expect(parseInt(colB(), 10)).toBe(start + 40)

    fireEvent.click(document.body) // the drag's own click
    fireEvent.pointerDown(q('td[data-cell="B4"]')!, { button: 0, clientX: 10 }) // an independent press
    fireEvent.click(q('td[data-cell="B4"]')!)
    fireEvent.keyDown(document.activeElement ?? document.body, { altKey: true, key: 'ArrowRight' })
    expect(parseInt(colB(), 10)).toBe(start + 60)
    fireEvent.keyDown(document.activeElement ?? document.body, { altKey: true, key: 'ArrowLeft' })
    expect(parseInt(colB(), 10)).toBe(start + 40)
    expect(q('[data-xv="addr"]')?.textContent).toBe('B4') // the selection did not move
  })

  it('leaves every other file card alone', async () => {
    const { getByTestId } = render(<Chat id="sess-A" path="/workspace/out/report.pdf" />)

    await new Promise(r => setTimeout(r, 400))
    expect(getByTestId('chat-sess-A').querySelector('[data-estmere-xlsx-open]')).toBeNull()
  })
})
