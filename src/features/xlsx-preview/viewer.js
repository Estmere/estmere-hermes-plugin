// The read-only workbook viewer: one overlay over the Desktop window, drawn with plain DOM (no React root needed, so it works on every Desktop the plugin
// supports). Sheet tabs, a scrolling grid with frozen panes and merged cells, zoom, search across the whole sheet, a formula bar that shows the saved
// result and the formula text, Refresh (reads the file again and says whether it changed) and Download (the original file). Every value is shown with
// textContent; the workbook never supplies markup, scripts, URLs or fonts to the page.
import { colName } from './workbook.js'
import { formatValue } from './numfmt.js'

export const XV_PAGE_ROWS = 500
export const XV_MAX_COLS = 200
const XV_COL_MAX = 480 // the most a column opens at (a file can ask for much wider)
const XV_COL_MIN = 18
const XV_COL_DRAG_MAX = 2000
const XV_ZOOMS = [50, 67, 75, 90, 100, 110, 125, 150, 175, 200]
const XV_BORDER = { dashDot: '1px dashed', dashDotDot: '1px dotted', dashed: '1px dashed', dotted: '1px dotted', double: '3px double', hair: '1px dotted', medium: '2px solid', mediumDashDot: '2px dashed', mediumDashDotDot: '2px dotted', mediumDashed: '2px dashed', slantDashDot: '2px dashed', thick: '3px solid', thin: '1px solid' }
const XV_HEX = /^#[0-9a-fA-F]{6}$/

const XV_CSS = `
.estmere-xlsx{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:stretch;justify-content:center;background:rgba(0,0,0,.38);font:13px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif}
.estmere-xlsx *{box-sizing:border-box}
.estmere-xlsx .xv-win{margin:28px;flex:1;display:flex;flex-direction:column;min-width:0;border-radius:10px;overflow:hidden;background:var(--background,#fff);color:var(--foreground,#1b1b1b);border:1px solid var(--ui-stroke-tertiary,rgba(0,0,0,.15));box-shadow:0 18px 60px rgba(0,0,0,.35)}
.estmere-xlsx .xv-head,.estmere-xlsx .xv-tools{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--ui-stroke-tertiary,rgba(0,0,0,.12));flex-wrap:wrap}
.estmere-xlsx .xv-title{font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.estmere-xlsx .xv-rev{color:var(--ui-text-secondary,#6b6b6b);font-size:12px;white-space:nowrap}
.estmere-xlsx .xv-badge{font-size:11px;padding:1px 6px;border-radius:99px;border:1px solid currentColor;color:var(--ui-text-secondary,#6b6b6b)}
.estmere-xlsx .xv-sp{flex:1}
.estmere-xlsx button{font:inherit;font-size:12px;padding:3px 9px;border-radius:6px;border:1px solid var(--ui-stroke-tertiary,rgba(0,0,0,.18));background:transparent;color:inherit;cursor:pointer}
.estmere-xlsx button:hover{background:rgba(127,127,127,.14)}
.estmere-xlsx button:disabled{opacity:.45;cursor:default}
.estmere-xlsx input{font:inherit;font-size:12px;padding:3px 8px;border-radius:6px;border:1px solid var(--ui-stroke-tertiary,rgba(0,0,0,.2));background:transparent;color:inherit;width:220px}
.estmere-xlsx .xv-fbar{display:flex;gap:8px;align-items:center;padding:4px 12px;border-bottom:1px solid var(--ui-stroke-tertiary,rgba(0,0,0,.12));font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;min-height:26px}
.estmere-xlsx .xv-addr{min-width:56px;font-weight:600}
.estmere-xlsx .xv-fx{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.estmere-xlsx .xv-notes{padding:6px 12px;font-size:12px;background:rgba(255,193,7,.12);border-bottom:1px solid rgba(255,193,7,.35)}
.estmere-xlsx .xv-notes:empty{display:none}
.estmere-xlsx .xv-body{flex:1;min-height:0;position:relative;background:#fff;color:#000}
.estmere-xlsx .xv-scroll{position:absolute;inset:0;overflow:auto}
.estmere-xlsx .xv-msg{padding:28px;color:#444;font-size:13px;max-width:640px}
.estmere-xlsx table{border-collapse:separate;border-spacing:0;table-layout:fixed;font-family:Calibri,Carlito,"Segoe UI",system-ui,sans-serif;font-size:11pt;color:#000}
.estmere-xlsx td,.estmere-xlsx th{height:20px;padding:0 3px;border-right:1px solid #e1e1e1;border-bottom:1px solid #e1e1e1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;vertical-align:bottom;background:#fff}
.estmere-xlsx th{position:sticky}
.estmere-xlsx thead th{overflow:visible}
.estmere-xlsx{-webkit-app-region:no-drag}
.estmere-xlsx *{-webkit-app-region:no-drag}
.estmere-xlsx .xv-grip{position:absolute;top:0;right:0;width:9px;height:100%;cursor:col-resize;z-index:5;touch-action:none;-webkit-user-select:none;user-select:none}
.estmere-xlsx .xv-grip::after{content:'';position:absolute;top:3px;bottom:3px;right:2px;width:2px;border-radius:1px;background:rgba(0,0,0,.18)}
.estmere-xlsx .xv-grip:hover::after,.estmere-xlsx .xv-grip.xv-dragging::after{background:#1a73e8}
.estmere-xlsx table.xv-nogrid td{border-color:transparent}
.estmere-xlsx th{position:sticky;background:#f3f3f3;color:#444;font-weight:400;font-size:11px;text-align:center;z-index:2;font-family:system-ui,sans-serif}
.estmere-xlsx thead th{top:0}
.estmere-xlsx tbody th{left:0}
.estmere-xlsx thead th.xv-corner{left:0;z-index:4}
.estmere-xlsx td.xv-frozen{position:sticky;z-index:1}
.estmere-xlsx td.xv-sel{outline:2px solid #1a73e8;outline-offset:-2px}
.estmere-xlsx td.xv-hit{background-image:linear-gradient(rgba(255,214,0,.45),rgba(255,214,0,.45))}
.estmere-xlsx td.xv-hit.xv-cur{background-image:linear-gradient(rgba(255,140,0,.6),rgba(255,140,0,.6))}
.estmere-xlsx td.xv-stale{box-shadow:inset 0 -2px 0 rgba(200,130,0,.55)}
.estmere-xlsx td.xv-missing{color:#8a5a00;font-style:italic;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:10pt;text-align:left!important;background-image:repeating-linear-gradient(45deg,rgba(255,193,7,.16) 0 6px,transparent 6px 12px)}
.estmere-xlsx .xv-acct{display:flex;justify-content:space-between;white-space:pre}
.estmere-xlsx .xv-tabs{display:flex;gap:2px;padding:4px 8px;border-top:1px solid var(--ui-stroke-tertiary,rgba(0,0,0,.12));overflow-x:auto;flex-shrink:0}
.estmere-xlsx .xv-tab{border-radius:0 0 6px 6px;border-top:none;white-space:nowrap}
.estmere-xlsx .xv-tab[aria-selected=true]{font-weight:600;background:rgba(127,127,127,.16)}
.estmere-xlsx .xv-tab.xv-hidden{font-style:italic;opacity:.7}
.estmere-xlsx .xv-pager{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--ui-text-secondary,#6b6b6b)}
`

const xvPx = w => Math.max(0, Math.round((w ?? 8.43) * 7 + 5))
const xvRowPx = pt => Math.max(0, Math.round((pt ?? 15) * 4 / 3))

/** The displayed text of one cell: {text, color, left?, right?, missing?}. */
export function cellText(cell, sheet, date1904 = false) {
  if (!cell) return { color: null, text: '' }
  if (cell.kind === 'missing') return { color: null, missing: true, text: cell.f || '—' }
  if (cell.kind === 'blank') return { color: null, text: '' }
  if (cell.kind === 'e') return { color: null, text: String(cell.v) }
  if (cell.kind === 'd') return { color: null, text: String(cell.v) }

  const xf = sheet.styles?.xfs?.[cell.s]

  return formatValue(cell.v, xf?.numFmt ?? 'General', { date1904 })
}

/** Every cell whose shown text (or formula) contains the query, in reading order: [{r, c}]. */
export function searchSheet(sheet, query, date1904 = false) {
  const q = String(query || '').trim().toLowerCase()

  if (!q || !sheet?.cells) return []

  const hits = []

  for (const [key, cell] of sheet.cells) {
    const shown = cellText(cell, sheet, date1904).text.toLowerCase()

    if (shown.includes(q) || (cell.f && cell.f.toLowerCase().includes(q)) || (cell.kind === 's' && String(cell.v).toLowerCase().includes(q))) {
      const [r, c] = key.split(',').map(Number)

      hits.push({ c, r })
    }
  }

  return hits.sort((a, b) => a.r - b.r || a.c - b.c)
}

function xvEl(doc, tag, attrs = {}, text) {
  const el = doc.createElement(tag)

  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue
    if (k === 'class') el.className = v
    else el.setAttribute(k, v === true ? '' : String(v))
  }

  if (text !== undefined) el.textContent = text

  return el
}

function xvCellStyle(td, xf, cell, shown) {
  const st = td.style
  const font = xf?.font

  if (font) {
    if (font.b) st.fontWeight = '700'
    if (font.i) st.fontStyle = 'italic'
    if (font.u || font.strike) st.textDecoration = `${font.u ? 'underline' : ''} ${font.strike ? 'line-through' : ''}`.trim()
    if (font.sz && font.sz > 3 && font.sz < 80) st.fontSize = `${font.sz}pt`
    if (font.color && XV_HEX.test(font.color)) st.color = font.color
  }

  if (shown.color && XV_HEX.test(shown.color)) st.color = shown.color
  if (xf?.fill && XV_HEX.test(xf.fill)) st.backgroundColor = xf.fill

  const b = xf?.border

  if (b) {
    for (const [side, prop] of [['t', 'borderTop'], ['r', 'borderRight'], ['b', 'borderBottom'], ['l', 'borderLeft']]) {
      const s = b[side]

      if (s && XV_BORDER[s.style]) st[prop] = `${XV_BORDER[s.style]} ${XV_HEX.test(s.color) ? s.color : '#000'}`
    }
  }

  const al = xf?.align ?? {}
  let h = al.h

  if ((!h || h === 'general') && cell?.align) h = cell.align
  if (!h || h === 'general') h = cell && (cell.kind === 'n' || cell.kind === 'missing') ? 'right' : cell && (cell.kind === 'b' || cell.kind === 'e') ? 'center' : 'left'
  if (h === 'centerContinuous' || h === 'distributed') h = 'center'
  if (h === 'fill' || h === 'justify') h = 'left'
  st.textAlign = h
  if (al.v === 'top') st.verticalAlign = 'top'
  else if (al.v === 'center') st.verticalAlign = 'middle'
  if (al.wrap) {
    st.whiteSpace = 'pre-wrap'
    st.wordBreak = 'break-word'
  }

  if (al.indent) st.paddingLeft = `${3 + al.indent * 9}px`
}

/**
 * Open the viewer.
 * @param {object} a
 * @param {Document} a.doc
 * @param {string} a.name                 file name shown in the title
 * @param {() => Promise<{workbook: object, revision: {sha256: string, size: number, readAt: number}}>} a.load   read + parse the file (again, on Refresh)
 * @param {() => Promise<{ok: boolean, note: string}>} a.download   save the original file
 * @param {() => void} [a.onClose]
 * @returns {{close: () => void, root: HTMLElement, ready: Promise<void>, state: () => object}}
 */
export function openViewer({ doc, download, load, name, onClose }) {
  if (!doc.getElementById('estmere-xlsx-css')) {
    const style = xvEl(doc, 'style', { id: 'estmere-xlsx-css' })

    style.textContent = XV_CSS
    doc.head.appendChild(style)
  }

  const previouslyFocused = doc.activeElement
  const root = xvEl(doc, 'div', { 'aria-label': `${name} (read-only preview)`, 'aria-modal': 'true', class: 'estmere-xlsx', 'data-estmere-xlsx-viewer': '', role: 'dialog' })
  const win = xvEl(doc, 'div', { class: 'xv-win' })
  const head = xvEl(doc, 'div', { class: 'xv-head' })
  const title = xvEl(doc, 'span', { class: 'xv-title', title: name }, name)
  const badge = xvEl(doc, 'span', { class: 'xv-badge' }, 'Read-only')
  const rev = xvEl(doc, 'span', { class: 'xv-rev', 'data-xv': 'revision' }, 'Reading…')
  const btnRefresh = xvEl(doc, 'button', { 'data-xv': 'refresh', title: 'Read the file again', type: 'button' }, 'Refresh')
  const btnDownload = xvEl(doc, 'button', { 'data-xv': 'download', title: 'Save the original file', type: 'button' }, 'Download')
  const btnClose = xvEl(doc, 'button', { 'aria-label': 'Close', 'data-xv': 'close', type: 'button' }, 'Close')

  head.append(title, badge, rev, xvEl(doc, 'span', { class: 'xv-sp' }), btnRefresh, btnDownload, btnClose)

  const tools = xvEl(doc, 'div', { class: 'xv-tools' })
  const search = xvEl(doc, 'input', { 'aria-label': 'Search this sheet', 'data-xv': 'search', placeholder: 'Search this sheet', type: 'search' })
  const hitsLabel = xvEl(doc, 'span', { class: 'xv-rev', 'data-xv': 'hits' }, '')
  const btnPrev = xvEl(doc, 'button', { 'aria-label': 'Previous match', 'data-xv': 'prev', type: 'button' }, '↑')
  const btnNext = xvEl(doc, 'button', { 'aria-label': 'Next match', 'data-xv': 'next', type: 'button' }, '↓')
  const btnOut = xvEl(doc, 'button', { 'aria-label': 'Zoom out', 'data-xv': 'zoom-out', type: 'button' }, '−')
  const zoomLabel = xvEl(doc, 'button', { 'aria-label': 'Reset zoom', 'data-xv': 'zoom', type: 'button' }, '100%')
  const btnIn = xvEl(doc, 'button', { 'aria-label': 'Zoom in', 'data-xv': 'zoom-in', type: 'button' }, '+')
  const pager = xvEl(doc, 'span', { class: 'xv-pager', 'data-xv': 'pager' })

  tools.append(search, btnPrev, btnNext, hitsLabel, xvEl(doc, 'span', { class: 'xv-sp' }), pager, btnOut, zoomLabel, btnIn)

  const fbar = xvEl(doc, 'div', { class: 'xv-fbar' })
  const addr = xvEl(doc, 'span', { class: 'xv-addr', 'data-xv': 'addr' }, '')
  const fx = xvEl(doc, 'span', { class: 'xv-fx', 'data-xv': 'fx' }, '')

  fbar.append(addr, fx)

  const notes = xvEl(doc, 'div', { class: 'xv-notes', 'data-xv': 'notes', role: 'note' })
  const body = xvEl(doc, 'div', { class: 'xv-body' })
  const scroll = xvEl(doc, 'div', { class: 'xv-scroll', 'data-xv': 'grid', tabindex: '0' })

  body.append(scroll)

  const tabs = xvEl(doc, 'div', { 'aria-label': 'Sheets', class: 'xv-tabs', 'data-xv': 'tabs', role: 'tablist' })

  win.append(head, tools, fbar, notes, body, tabs)
  root.append(win)
  doc.body.appendChild(root)

  const st = { book: null, closed: false, colW: new Map(), current: -1, readGen: 0, sheetGen: 0, hits: [], page: 0, revision: null, sel: null, sheet: null, sheetIndex: 0, zoom: 100, loadedAt: null }

  const message = text => {
    scroll.replaceChildren(xvEl(doc, 'div', { class: 'xv-msg', 'data-xv': 'message' }, text))
  }

  const revText = () => {
    const r = st.revision

    if (!r) return ''

    const kb = r.size < 1024 * 1024 ? `${Math.max(1, Math.round(r.size / 1024))} KB` : `${(r.size / (1024 * 1024)).toFixed(1)} MB`
    const at = new Date(r.readAt)

    return `${kb} · rev ${r.sha256.slice(0, 12)} · read ${at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}`
  }

  function setNotes(extra = []) {
    const s = st.sheet
    const lines = [...(st.book?.notes ?? []), ...extra]

    if (s && !s.empty) {
      if (s.missing) lines.push(`${s.missing} formula cell${s.missing === 1 ? ' has' : 's have'} no saved result: the file was saved without calculating it, so the striped cells show their formula. This preview never recalculates; open it in Excel (or have the agent recalculate it) to see the numbers.`)
      if (s.truncated) lines.push(`This sheet is very large: only its first ${s.cellCount.toLocaleString()} cells are shown. Download it for the rest.`)
      if (s.maxCol > XV_MAX_COLS) lines.push(`Only the first ${XV_MAX_COLS} columns are shown.`)
    }

    notes.textContent = lines.join(' ')
  }

  function describe(r, c) {
    const s = st.sheet
    const cell = s?.cells?.get(`${r},${c}`)

    addr.textContent = `${colName(c)}${r}`

    if (!cell || cell.kind === 'blank') fx.textContent = ''
    else if (cell.kind === 'missing') fx.textContent = `${cell.f}   (no saved result; not recalculated here)`
    else {
      const shown = cellText(cell, s, st.book?.date1904).text
      const raw = cell.kind === 'n' ? String(cell.v) : cell.kind === 'b' ? (cell.v ? 'TRUE' : 'FALSE') : String(cell.v)

      fx.textContent = cell.f ? `${cell.f}   → ${shown}${st.book?.staleCache ? '   (saved result; this file asks Excel to recalculate, so it may be out of date)' : ''}` : raw === shown ? shown : `${shown}   (value ${raw})`
    }

    fx.title = fx.textContent
  }

  function render() {
    st.endDrag?.() // a redraw replaces the header a drag was holding
    const s = st.sheet

    if (!s) return
    if (s.empty) {
      message(s.empty)
      pager.textContent = ''

      return
    }

    const maxRow = Math.max(1, s.maxRow)
    const maxCol = Math.max(1, Math.min(s.maxCol, XV_MAX_COLS))
    const pages = Math.max(1, Math.ceil(maxRow / XV_PAGE_ROWS))

    st.page = Math.min(Math.max(0, st.page), pages - 1)

    const r0 = st.page * XV_PAGE_ROWS + 1
    const r1 = Math.min(maxRow, r0 + XV_PAGE_ROWS - 1)
    const colInfo = c => s.cols.find(k => c >= k.min && c <= k.max) ?? null
    const hiddenCol = c => !!colInfo(c)?.hidden
    const widths = []
    const table = xvEl(doc, 'table', { class: s.gridLines ? '' : 'xv-nogrid', 'data-xv': 'table' })
    const colgroup = xvEl(doc, 'colgroup')

    colgroup.append(xvEl(doc, 'col', { style: 'width:46px' }))

    // widths: a column the person dragged keeps that width (per sheet); otherwise the file's width, capped so one very wide column cannot push the rest away
    const dragged = st.colW.get(st.sheetIndex) ?? new Map()
    const cols = []

    for (let c = 1; c <= maxCol; c++) {
      const w = hiddenCol(c) ? 0 : dragged.get(c) ?? Math.min(XV_COL_MAX, xvPx(colInfo(c)?.width ?? s.defaultColWidth))

      widths[c] = w

      if (w) {
        const col = xvEl(doc, 'col', { 'data-col': c, style: `width:${w}px` })

        cols[c] = col
        colgroup.append(col)
      }
    }

    table.append(colgroup)
    // a fixed layout needs the table's own width: without it the browser sizes columns to their longest text
    const fitWidth = () => {
      let total = 46

      for (let c = 1; c <= maxCol; c++) total += widths[c] || 0
      table.style.width = `${total}px`
    }

    fitWidth()
    table.style.zoom = String(st.zoom / 100)

    const thead = xvEl(doc, 'thead')
    const hr = xvEl(doc, 'tr')

    hr.append(xvEl(doc, 'th', { class: 'xv-corner' }, ''))

    // one column drag, started from a header grip or from a cell's right edge. Pointer events with capture on the element pressed (moves keep
    // coming outside the window), mouse events as a fallback where pointer events do not reach a plugin overlay.
    const startColDrag = (e, kind, c, el) => {
      if (e.button !== undefined && e.button !== 0) return
      e.preventDefault()
      e.stopPropagation()
      // a mousedown that follows a handled pointerdown is the same press
      if (kind === 'mouse' && st.endDrag) return
      st.endDrag?.()

      const id = e.pointerId
      const startX = e.clientX
      const start = widths[c]
      const scale = st.zoom / 100
      const moveType = kind === 'pointer' ? 'pointermove' : 'mousemove'
      const upType = kind === 'pointer' ? 'pointerup' : 'mouseup'
      let moved = false
      const mine = ev => kind !== 'pointer' || ev.pointerId === undefined || id === undefined || ev.pointerId === id
      const move = ev => {
        if (!mine(ev)) return
        // a move with no button down means the drag ended outside the window
        if (ev.buttons === 0 && moved) return end()
        moved = true
        setWidth(c, start + (ev.clientX - startX) / scale)
      }
      const end = ev => {
        if (ev && !mine(ev)) return
        for (const t of [el, doc]) {
          t.removeEventListener(moveType, move, true)
          t.removeEventListener(upType, end, true)
          t.removeEventListener('pointercancel', end, true)
        }
        el.classList?.remove('xv-dragging')
        try {
          if (kind === 'pointer' && id !== undefined) el.releasePointerCapture?.(id)
        } catch {
          // already released
        }
        if (st.endDrag === end) st.endDrag = null
        // the click that ends a drag must not also select a cell (the next independent press clears this)
        if (moved) st.suppressClick = true
        // a frozen column's neighbours are pinned by offset: redraw so they follow its new width (only after a real drag, so a double-click still lands)
        if (moved && c <= frozenCols && !st.closed) render()
      }

      st.endDrag = end
      el.classList?.add('xv-dragging')
      try {
        if (kind === 'pointer' && id !== undefined) el.setPointerCapture?.(id)
      } catch {
        // capture refused: the document listeners still follow the drag
      }
      for (const t of [el, doc]) {
        t.addEventListener(moveType, move, true)
        t.addEventListener(upType, end, true)
        if (kind === 'pointer') t.addEventListener('pointercancel', end, true)
      }
    }
    const fitCol = c => {
      // the widest text in the column on this page, measured in the cells' own font where the browser can measure
      const ctx = doc.createElement('canvas').getContext?.('2d') ?? null
      let longest = 0

      for (const td of table.querySelectorAll('td[data-cell]')) {
        if (td.colSpan > 1 || td.getAttribute('data-cell').replace(/\d+$/, '') !== colName(c)) continue

        const text = td.textContent || ''
        let w = text.length * 7.5

        if (ctx) {
          const cs = doc.defaultView?.getComputedStyle?.(td)

          if (cs?.font) ctx.font = cs.font
          w = ctx.measureText(text).width
        }

        longest = Math.max(longest, w)
      }

      setWidth(c, Math.max(longest, 15) + 12)
      if (c <= frozenCols) render()
    }

    st.startColDrag = startColDrag
    st.fitCol = fitCol

    for (let c = 1; c <= maxCol; c++) {
      if (!widths[c]) continue

      const th = xvEl(doc, 'th', { 'data-col': c, scope: 'col' }, colName(c))
      const grip = xvEl(doc, 'span', { 'aria-hidden': 'true', class: 'xv-grip', 'data-xv-grip': c, title: 'Drag to resize, double-click to fit (or select a cell and press Alt+→ / Alt+←)' })

      // drag the header's right edge to resize the column (as in Excel); double-click fits it to its longest text on this page
      grip.addEventListener('pointerdown', e => startColDrag(e, 'pointer', c, grip))
      grip.addEventListener('mousedown', e => startColDrag(e, 'mouse', c, grip))
      grip.addEventListener('dblclick', e => {
        e.preventDefault()
        e.stopPropagation()
        fitCol(c)
      })
      th.append(grip)
      hr.append(th)
    }

    st.resizeCol = (c, delta) => {
      if (!widths[c]) return
      setWidth(c, widths[c] + delta)
      if (c <= frozenCols) render()
    }

    const setWidth = (c, px) => {
      const w = Math.round(Math.max(XV_COL_MIN, Math.min(XV_COL_DRAG_MAX, px)))

      widths[c] = w
      cols[c]?.style && (cols[c].style.width = `${w}px`)
      dragged.set(c, w)
      st.colW.set(st.sheetIndex, dragged)
      fitWidth()
    }

    thead.append(hr)
    table.append(thead)

    // merged ranges: the anchor spans, the rest is skipped
    const covered = new Set()
    const anchors = new Map()

    for (const m of s.merges) {
      if (m.r2 < r0 || m.r1 > r1) continue

      const ar = Math.max(m.r1, r0)

      anchors.set(`${ar},${m.c1}`, m)

      for (let r = ar; r <= Math.min(m.r2, r1); r++) for (let c = m.c1; c <= Math.min(m.c2, maxCol); c++) if (r !== ar || c !== m.c1) covered.add(`${r},${c}`)
    }

    // frozen panes: sticky offsets
    const frozenCols = Math.min(s.frozen.cols, maxCol)
    const frozenRows = s.frozen.rows
    const leftOf = []
    let acc = 46

    for (let c = 1; c <= frozenCols; c++) {
      leftOf[c] = acc
      acc += widths[c] ?? 0
    }

    const topOf = []
    let accTop = 21

    for (let r = 1; r <= Math.min(frozenRows, maxRow); r++) {
      topOf[r] = accTop
      accTop += s.rows.get(r)?.hidden ? 0 : xvRowPx(s.rows.get(r)?.ht ?? s.defaultRowHeight)
    }

    const hitSet = new Set(st.hits.map(h => `${h.r},${h.c}`))
    const cur = st.current >= 0 ? st.hits[st.current] : null
    const tbody = xvEl(doc, 'tbody')
    const rowsToDraw = []

    // frozen rows stay on every page
    for (let r = 1; r <= Math.min(frozenRows, r0 - 1); r++) rowsToDraw.push(r)
    for (let r = r0; r <= r1; r++) rowsToDraw.push(r)

    for (const r of rowsToDraw) {
      const info = s.rows.get(r)

      if (info?.hidden) continue

      const tr = xvEl(doc, 'tr', { 'data-row': r })
      const hpx = xvRowPx(info?.ht ?? s.defaultRowHeight)

      tr.style.height = `${hpx}px`

      const th = xvEl(doc, 'th', { scope: 'row' }, String(r))

      if (r <= frozenRows) {
        th.style.top = `${topOf[r]}px`
        th.style.zIndex = '3'
      }

      tr.append(th)

      for (let c = 1; c <= maxCol; c++) {
        if (!widths[c]) continue

        const key = `${r},${c}`

        if (covered.has(key)) continue

        const cell = s.cells.get(key)
        const shown = cellText(cell, s, st.book?.date1904)
        const td = xvEl(doc, 'td', { 'data-cell': `${colName(c)}${r}` })
        const m = anchors.get(key)

        if (m) {
          const rs = Math.min(m.r2, r1) - r + 1
          let cs = 0

          for (let k = m.c1; k <= Math.min(m.c2, maxCol); k++) if (widths[k]) cs++
          if (rs > 1) td.rowSpan = rs
          if (cs > 1) td.colSpan = cs
        }

        xvCellStyle(td, s.styles?.xfs?.[cell?.s ?? 0], cell, shown)

        if (shown.missing) {
          td.classList.add('xv-missing')
          td.title = `${cell.f}: no saved result. This preview never recalculates.`
          td.textContent = shown.text
        } else if (shown.left !== undefined) {
          const box = xvEl(doc, 'span', { class: 'xv-acct' })

          box.append(xvEl(doc, 'span', {}, shown.left), xvEl(doc, 'span', {}, shown.right))
          td.append(box)
        } else {
          td.textContent = shown.text
          if (shown.text.length > 12) td.title = shown.text // the full text, when the column cuts it
        }

        if (st.book?.staleCache && cell?.f && !shown.missing) td.classList.add('xv-stale')
        if (hitSet.has(key)) td.classList.add('xv-hit')
        if (cur && cur.r === r && cur.c === c) td.classList.add('xv-cur')
        if (st.sel && st.sel.r === r && st.sel.c === c) td.classList.add('xv-sel')

        const fr = r <= frozenRows
        const fc = c <= frozenCols

        if (fr || fc) {
          td.classList.add('xv-frozen')
          if (fr) td.style.top = `${topOf[r]}px`
          if (fc) td.style.left = `${leftOf[c]}px`
          if (fr && fc) td.style.zIndex = '2'
        }

        tr.append(td)
      }

      tbody.append(tr)
    }

    table.append(tbody)
    scroll.replaceChildren(table)

    pager.replaceChildren()

    if (pages > 1) {
      const prev = xvEl(doc, 'button', { 'aria-label': 'Previous rows', 'data-xv': 'page-prev', type: 'button' }, '‹')
      const next = xvEl(doc, 'button', { 'aria-label': 'Next rows', 'data-xv': 'page-next', type: 'button' }, '›')

      prev.disabled = st.page === 0
      next.disabled = st.page >= pages - 1
      // the same destination rules as the keyboard (hidden rows skipped, a merged cell selects its top-left)
      const pageSel = () => moveSel(0, 0, { c: st.sel?.c ?? 1, r: st.page * XV_PAGE_ROWS + 1 })

      prev.onclick = () => {
        st.page -= 1
        pageSel()
        render()
        scroll.scrollTop = 0
      }
      next.onclick = () => {
        st.page += 1
        pageSel()
        render()
        scroll.scrollTop = 0
      }
      pager.append(prev, xvEl(doc, 'span', { 'data-xv': 'rows' }, `Rows ${r0.toLocaleString()}–${r1.toLocaleString()} of ${maxRow.toLocaleString()}`), next)
    }
  }

  function drawTabs() {
    tabs.replaceChildren()
    ;(st.book?.sheets ?? []).forEach((sh, i) => {
      const hidden = sh.state !== 'visible'
      const tab = xvEl(doc, 'button', { 'aria-selected': i === st.sheetIndex ? 'true' : 'false', class: `xv-tab${hidden ? ' xv-hidden' : ''}`, 'data-sheet': i, role: 'tab', title: hidden ? `${sh.name} (hidden in Excel)` : sh.name, type: 'button' }, hidden ? `${sh.name} · hidden` : sh.name)

      tab.onclick = () => void showSheet(i)
      tabs.append(tab)
    })
  }

  async function showSheet(i, { keepView = false } = {}) {
    // the latest tab click (or a new revision's first draw) wins: a slower sheet load that finishes after it is dropped
    const gen = ++st.sheetGen
    const book = st.book

    st.sheetIndex = i
    st.sheet = null // nothing of the previous sheet is drawn under the new tab while it loads
    drawTabs()

    if (!keepView) {
      st.page = 0
      st.sel = { c: 1, r: 1 } // A1 is selected when a sheet opens, as in Excel
      st.hits = []
      st.current = -1
    }

    message('Reading sheet…')

    let sheet

    try {
      sheet = await book.sheet(i)
    } catch (error) {
      sheet = { empty: error?.message || 'This sheet could not be read.' }
    }

    if (st.closed || gen !== st.sheetGen || book !== st.book) return

    st.sheet = sheet

    if (search.value.trim()) runSearch(false)
    setNotes()
    render()
    if (st.sel) describe(st.sel.r, st.sel.c)
    else {
      addr.textContent = ''
      fx.textContent = ''
    }
  }

  function runSearch(jump = true) {
    st.hits = searchSheet(st.sheet, search.value, st.book?.date1904)
    st.current = st.hits.length ? 0 : -1
    hitsLabel.textContent = search.value.trim() ? (st.hits.length ? `1 of ${st.hits.length}` : 'No matches') : ''
    if (jump) goto(st.current)
  }

  function goto(k) {
    if (!st.hits.length) {
      render()

      return
    }

    st.current = (k + st.hits.length) % st.hits.length

    const h = st.hits[st.current]

    hitsLabel.textContent = `${st.current + 1} of ${st.hits.length}`
    st.sel = h
    st.page = Math.floor((h.r - 1) / XV_PAGE_ROWS)
    render()
    describe(h.r, h.c)
    scroll.querySelector(`td[data-cell="${colName(h.c)}${h.r}"]`)?.scrollIntoView?.({ block: 'center', inline: 'center' })
  }

  async function read(refresh) {
    // reads have their own generation: a tab click never cancels a refresh, and an unchanged refresh never cancels a tab's load
    const gen = ++st.readGen

    btnRefresh.disabled = true
    rev.textContent = refresh ? 'Reading again…' : 'Reading…'

    let got

    try {
      got = await load()
    } catch (error) {
      if (st.closed || gen !== st.readGen) return

      btnRefresh.disabled = false

      if (refresh && st.book) {
        rev.textContent = `${revText()} · refresh failed`
        setNotes([`Refresh failed: ${error?.message || 'the file could not be read'}. Still showing the copy read earlier.`])

        return
      }

      rev.textContent = 'Not opened'
      message(`${error?.message || 'This file could not be opened.'} You can still Download the original file.`)

      return
    }

    if (st.closed || gen !== st.readGen) return

    btnRefresh.disabled = false

    const changed = refresh && st.revision && got.revision.sha256 !== st.revision.sha256

    if (refresh && st.revision && !changed) {
      st.revision = { ...st.revision, readAt: got.revision.readAt }
      rev.textContent = `${revText()} · unchanged`

      return
    }

    st.book = got.workbook
    st.revision = got.revision
    rev.textContent = `${revText()}${changed ? ' · updated' : ''}`

    const keep = refresh && st.sheetIndex < st.book.sheets.length
    const first = st.book.sheets.findIndex(s => s.state === 'visible' && s.kind === 'worksheet')

    await showSheet(keep ? st.sheetIndex : first >= 0 ? first : 0, { keepView: !!keep })
  }

  function close() {
    if (st.closed) return

    st.closed = true
    st.endDrag?.()
    doc.removeEventListener('keydown', onKey, true)
    root.remove()

    try {
      previouslyFocused?.focus?.()
    } catch {
      // the element is gone
    }

    onClose?.()
  }

  function setZoom(z) {
    st.zoom = z
    zoomLabel.textContent = `${z}%`
    scroll.querySelector('table')?.style && (scroll.querySelector('table').style.zoom = String(z / 100))
  }

  // move the selected cell like Excel does (hidden rows and columns are skipped; crossing a 500-row page turns it)
  function moveSel(dr, dc, abs = null) {
    const sh = st.sheet

    if (!sh || sh.empty) return

    const maxRow = Math.max(1, sh.maxRow)
    const maxCol = Math.max(1, Math.min(sh.maxCol, XV_MAX_COLS))
    const hiddenRow = r => !!sh.rows.get(r)?.hidden
    const hiddenCol = c => !!sh.cols.find(k => c >= k.min && c <= k.max)?.hidden
    const mergeAt = (r, c) => sh.merges.find(g => r >= g.r1 && r <= g.r2 && c >= g.c1 && c <= g.c2) ?? null
    let { c, r } = st.sel ?? { c: 1, r: 1 }

    if (abs) ({ c = c, r = r } = abs)
    else if (st.sel) {
      // a move leaves a merged range from its far edge in the direction of travel
      const m = mergeAt(r, c)
      const fromR = m ? (dr > 0 ? m.r2 : dr < 0 ? m.r1 : r) : r
      const fromC = m ? (dc > 0 ? m.c2 : dc < 0 ? m.c1 : c) : c

      r = Math.min(maxRow, Math.max(1, fromR + dr))
      c = Math.min(maxCol, Math.max(1, fromC + dc))
    }

    // step past hidden rows/columns in the direction of travel (back the other way at an edge); bounded, so an all-hidden sheet cannot loop
    const step = (v, d, max, hidden) => {
      let k = v

      for (let n = 0; hidden(k) && n <= max; n++) {
        if (k + (d || 1) >= 1 && k + (d || 1) <= max) k += d || 1
        else break
      }

      for (let n = 0; hidden(k) && n <= max; n++) {
        if (k - (d || 1) >= 1 && k - (d || 1) <= max) k -= d || 1
        else break
      }

      return k
    }

    r = step(r, Math.sign(dr), maxRow, hiddenRow)
    c = step(c, Math.sign(dc), maxCol, hiddenCol)

    // every destination is a drawn cell: a cell covered by a merged range selects the range's top-left cell
    const m = mergeAt(r, c)

    if (m) {
      r = m.r1
      c = m.c1
    }

    st.sel = { c, r }

    const page = Math.floor((r - 1) / XV_PAGE_ROWS)

    if (page !== st.page) {
      st.page = page
      render()
    } else {
      scroll.querySelector('td.xv-sel')?.classList.remove('xv-sel')
      scroll.querySelector(`td[data-cell="${colName(c)}${r}"]`)?.classList.add('xv-sel')
    }

    describe(r, c)
    scroll.querySelector(`td[data-cell="${colName(c)}${r}"]`)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }

  const XV_NAV = {
    ArrowDown: [1, 0],
    ArrowLeft: [0, -1],
    ArrowRight: [0, 1],
    ArrowUp: [-1, 0],
    End: null,
    Enter: [1, 0],
    Home: null,
    PageDown: [20, 0],
    PageUp: [-20, 0],
    Tab: [0, 1]
  }

  function onKey(e) {
    if (st.closed) return

    const inSearch = e.target === search

    // the viewer is modal: arrows drive the grid unless the person is typing in a text field
    const typing = inSearch || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName ?? '') || e.target?.isContentEditable === true

    // Alt+Right / Alt+Left widen or narrow the selected cell's column (a keyboard way to resize)
    if (!typing && e.altKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && st.sel && st.resizeCol) {
      e.preventDefault()
      e.stopPropagation()
      st.resizeCol(st.sel.c, e.key === 'ArrowRight' ? 20 : -20)

      return
    }

    if (!typing && !e.altKey && Object.prototype.hasOwnProperty.call(XV_NAV, e.key)) {
      if (e.target?.tagName === 'BUTTON' && (e.key === 'Enter' || e.key === 'Tab')) return

      e.preventDefault()
      e.stopPropagation()

      const sh = st.sheet
      const mod = e.ctrlKey || e.metaKey

      if (e.key === 'Home') moveSel(0, 0, mod ? { c: 1, r: 1 } : { c: 1 })
      else if (e.key === 'End') moveSel(0, 0, mod ? { c: Math.min(sh?.maxCol ?? 1, XV_MAX_COLS), r: sh?.maxRow ?? 1 } : { c: Math.min(sh?.maxCol ?? 1, XV_MAX_COLS) })
      else if (mod && e.key.startsWith('Arrow')) {
        const [dr, dc] = XV_NAV[e.key]

        moveSel(0, 0, dr ? { r: dr > 0 ? sh?.maxRow ?? 1 : 1 } : { c: dc > 0 ? Math.min(sh?.maxCol ?? 1, XV_MAX_COLS) : 1 })
      } else {
        const [dr, dc] = XV_NAV[e.key]

        moveSel(e.shiftKey && (e.key === 'Tab' || e.key === 'Enter') ? -dr : dr, e.shiftKey && (e.key === 'Tab' || e.key === 'Enter') ? -dc : dc)
      }

      scroll.focus?.({ preventScroll: true })

      return
    }

    if (e.key === 'Escape') {
      e.stopPropagation()
      e.preventDefault()
      close()
    } else if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) {
      e.preventDefault()
      setZoom(XV_ZOOMS[Math.min(XV_ZOOMS.length - 1, XV_ZOOMS.indexOf(st.zoom) + 1)])
    } else if ((e.ctrlKey || e.metaKey) && e.key === '-') {
      e.preventDefault()
      setZoom(XV_ZOOMS[Math.max(0, XV_ZOOMS.indexOf(st.zoom) - 1)])
    } else if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
      e.preventDefault()
      search.focus()
    }
  }

  doc.addEventListener('keydown', onKey, true)
  root.addEventListener('mousedown', e => {
    if (e.target === root) close()
  })
  btnClose.onclick = close
  btnRefresh.onclick = () => void read(true)
  btnDownload.onclick = async () => {
    btnDownload.disabled = true

    try {
      const res = await download()

      btnDownload.textContent = res?.ok ? 'Saved' : 'Download'
      if (!res?.ok && res?.note) setNotes([res.note])
    } catch (error) {
      setNotes([`Download failed: ${error?.message || 'unknown error'}`])
    } finally {
      btnDownload.disabled = false
      setTimeout(() => {
        if (!st.closed) btnDownload.textContent = 'Download'
      }, 2000)
    }
  }
  btnIn.onclick = () => setZoom(XV_ZOOMS[Math.min(XV_ZOOMS.length - 1, XV_ZOOMS.indexOf(st.zoom) + 1)])
  btnOut.onclick = () => setZoom(XV_ZOOMS[Math.max(0, XV_ZOOMS.indexOf(st.zoom) - 1)])
  zoomLabel.onclick = () => setZoom(100)
  search.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault()

      if (e.shiftKey) goto(st.current - 1)
      else if (st.hits.length && st.lastQuery === search.value) goto(st.current + 1)
      else {
        st.lastQuery = search.value
        runSearch(true)
      }
    }
  })
  search.addEventListener('input', () => {
    st.lastQuery = search.value
    runSearch(true)
  })
  btnNext.onclick = () => goto(st.current + 1)
  btnPrev.onclick = () => goto(st.current - 1)
  // Inside Desktop the header row can sit under the window's drag band, which takes the mouse from it. So a column also resizes from the right
  // edge of any cell in it, like a column border in Excel: the cursor turns into ↔ there.
  const XV_EDGE = 5
  const edgeCol = e => {
    const cell = e.target?.closest?.('td[data-cell], th[data-col]')

    if (!cell || cell.colSpan > 1 || !scroll.contains(cell)) return 0

    const r = cell.getBoundingClientRect()

    if (!(r.width > 0) || e.clientX < r.right - XV_EDGE || e.clientX > r.right + 1) return 0

    const ref = cell.getAttribute('data-col') ?? /^([A-Z]+)\d+$/.exec(cell.getAttribute('data-cell') ?? '')?.[1]

    if (!ref) return 0
    if (/^\d+$/.test(ref)) return Number(ref)

    let c = 0

    for (const ch of ref) c = c * 26 + (ch.charCodeAt(0) - 64)

    return c
  }
  const edgeHover = e => {
    if (st.endDrag) return
    scroll.style.cursor = edgeCol(e) ? 'col-resize' : ''
  }

  scroll.addEventListener('pointermove', edgeHover)
  scroll.addEventListener('mousemove', edgeHover)
  scroll.addEventListener('pointerdown', e => {
    const c = edgeCol(e)

    if (c && st.startColDrag) st.startColDrag(e, 'pointer', c, e.target.closest('td[data-cell], th[data-col]') ?? scroll)
    else st.suppressClick = false
  }, true)
  scroll.addEventListener('mousedown', e => {
    const c = edgeCol(e)

    if (c && st.startColDrag) st.startColDrag(e, 'mouse', c, e.target.closest('td[data-cell], th[data-col]') ?? scroll)
    else if (!st.endDrag) st.suppressClick = false
  }, true)
  scroll.addEventListener('dblclick', e => {
    const c = edgeCol(e)

    if (c && st.fitCol) {
      e.preventDefault()
      e.stopPropagation()
      st.fitCol(c)
    }
  }, true)

  scroll.addEventListener('click', e => {
    if (st.suppressClick) {
      st.suppressClick = false

      return
    }

    const td = e.target?.closest?.('td[data-cell]')

    if (!td) return

    const m = /^([A-Z]+)(\d+)$/.exec(td.getAttribute('data-cell'))

    if (!m) return

    let c = 0

    for (const ch of m[1]) c = c * 26 + (ch.charCodeAt(0) - 64)

    scroll.querySelector('td.xv-sel')?.classList.remove('xv-sel')
    td.classList.add('xv-sel')
    st.sel = { c, r: Number(m[2]) }
    describe(st.sel.r, c)
    scroll.focus?.({ preventScroll: true })
  })

  message('Reading…')

  const ready = read(false)

  // the grid has focus, so arrow keys work at once (Ctrl/Cmd+F goes to search)
  setTimeout(() => scroll.focus?.({ preventScroll: true }), 0)

  return { close, ready, refresh: () => read(true), root, state: () => ({ ...st }) }
}
