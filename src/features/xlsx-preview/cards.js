// xlsx-preview, the parts that need no React (tested in plain Node). Feature: open an Excel workbook from a chat in one click, read-only.
//
// Where: every .xlsx/.xlsm file card Desktop draws in a chat transcript (the card with the file name, Download and "Open preview") gets a "View" button. One
// click opens the workbook in a read-only viewer over the window: sheet tabs, scroll, zoom, search, number formats and fonts, the formula text beside each
// cached result, an explicit mark on a formula that was saved without a result, Refresh, and Download of the original file.
//
// Which chat a card belongs to: the plugin's `composer.top` contribution (the app's official per-chat mount, told its own chat's session id) leaves one
// hidden marker inside each chat's own view. A card belongs to the chat whose marker shares its nearest ancestor; a card with no marker or with markers of
// more than one chat around it is refused (nothing is read). The bytes are read from THAT chat's backend with the session's own owner route
// (`/api/fs/read-data-url`, the read Desktop's own preview pane uses, with `session_id` so the backend checks the chat belongs to that profile); a chat that
// is not the focused one or the window's active chat is refused rather than read through some other connection.
//
// Never: an upload, a network fetch other than that one read, a macro, a recalculation, an edit or a write. A file the viewer cannot read (not a workbook,
// damaged, password-protected, too large) shows why, and Download still saves the original through Desktop's own save path.
import { openDelimited } from './csv.js'
import { openWorkbook } from './workbook.js'
import { openViewer } from './viewer.js'
import { XlsxError } from './zip.js'

export const XP_MAX_BYTES = 25 * 1024 * 1024
const XP_SETTLE_MS = 2500
const XP_SETTLE_STEP_MS = 150
const XP_EXT = /\.(xlsx|xlsm|csv|tsv)$/i
const XP_TEXT = /\.(csv|tsv)$/i
export const XP_MARK = 'data-estmere-xlsx-session'
export const XP_RUNTIME = 'data-estmere-xlsx-runtime'
const XP_DONE = 'data-estmere-xlsx-card'

const xpBase = path => String(path).split(/[\\/]/).pop()

/** Is this element Desktop's file card for a workbook? -> {path, card, anchor} or null. The card: a div whose children are an icon, a `span[title=<path>]`
 *  showing the file's base name, and its buttons (Download / Reveal, Open preview). */
export function workbookCardOf(span) {
  if (!span || span.tagName !== 'SPAN') return null
  // never the viewer's own title
  if (typeof span.closest === 'function' && span.closest('[data-estmere-xlsx-viewer]')) return null

  const path = span.getAttribute('title') || ''

  if (!XP_EXT.test(path) || path.length > 2000 || /[\n\r\0]/.test(path)) return null
  if ((span.textContent || '').trim() !== xpBase(path)) return null

  const card = span.parentElement

  if (!card || card.tagName !== 'DIV') return null

  const buttons = [...card.children].filter(el => el.tagName === 'BUTTON')

  if (!buttons.length || buttons.length > 3) return null

  return { anchor: buttons[buttons.length - 1], card, path }
}

const XP_SURFACE = '[data-chat-surface]'

/** The chat a card sits in: {sid, runtime} from the composer marker of the card's own chat view, or null.
 *  Desktop marks every chat view (main and tiles) `[data-chat-surface]`: the card and exactly one chat's marker must share the card's NEAREST surface (markers
 *  of a surface nested inside it do not count). A card outside any surface on a Desktop that has surfaces is refused. Only on a Desktop with no surfaces at
 *  all (older builds) is the nearest ancestor holding markers used. */
export function sessionOfCard(card, root) {
  const doc = card?.ownerDocument
  const surface = typeof card?.closest === 'function' ? card.closest(XP_SURFACE) : null
  const pick = marks => {
    const ids = new Set(marks.map(m => m.getAttribute(XP_MARK)).filter(Boolean))

    if (ids.size !== 1) return null

    const sid = [...ids][0]

    return { runtime: marks[0].getAttribute(XP_RUNTIME) || sid, sid }
  }

  if (surface) return pick([...surface.querySelectorAll(`[${XP_MARK}]`)].filter(m => typeof m.closest !== 'function' || m.closest(XP_SURFACE) === surface))
  if (doc && typeof doc.querySelector === 'function' && doc.querySelector(XP_SURFACE)) return null

  for (let el = card?.parentElement; el && el !== root?.parentElement; el = el.parentElement) {
    const marks = [...el.querySelectorAll(`[${XP_MARK}]`)]

    if (marks.length) return pick(marks)
  }

  return null
}

/** The owner route to read a chat's files with, or null (refused). On a Desktop with focus owners (v1.x): only the focused chat, and only once the app has
 *  resolved which connection and profile own it. On an older Desktop without them: only the window's active chat, on the active connection. The backend
 *  also refuses a session_id its profile does not own. */
export function routeForSession(host, chat) {
  if (!chat?.sid) return null

  const get = atom => (atom && typeof atom.get === 'function' ? atom.get() : undefined)
  const st = host?.state ?? {}
  const mine = id => !!id && (id === chat.sid || id === chat.runtime)

  if (st.focusedSessionId || st.focusedStoredSessionId || st.focusedSessionOwner) {
    const owner = get(st.focusedSessionOwner)
    const focused = mine(get(st.focusedSessionId)) || mine(get(st.focusedStoredSessionId))

    return focused && owner && typeof owner.connectionId === 'string' && owner.connectionId && typeof owner.profile === 'string'
      ? { connectionId: owner.connectionId, profile: owner.profile }
      : null
  }

  return mine(get(st.activeSessionId)) ? {} : null
}

async function xpSha256(bytes) {
  const subtle = globalThis.crypto?.subtle

  if (!subtle) return null

  const d = new Uint8Array(await subtle.digest('SHA-256', bytes))

  return Array.from(d, b => b.toString(16).padStart(2, '0')).join('')
}

function xpBytes(dataUrl) {
  const m = typeof dataUrl === 'string' ? /^data:[^,]*;base64,([A-Za-z0-9+/=\s]*)$/.exec(dataUrl) : null

  if (!m) return null

  const bin = atob(m[1].replace(/\s+/g, ''))
  const out = new Uint8Array(bin.length)

  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)

  return out
}

const xpReadError = error => {
  const msg = String(error?.message || error || '')

  if (/413|too large/i.test(msg)) return new XlsxError('too-large', 'This workbook is too large to preview here.')
  if (/404|not found/i.test(msg)) return new XlsxError('missing', 'This file is no longer in the chat\'s workspace, or this chat cannot read it.')
  if (/403|forbidden|denied/i.test(msg)) return new XlsxError('denied', 'This chat is not allowed to read that file.')

  return new XlsxError('read', `The file could not be read from the chat's server${msg ? ` (${msg.slice(0, 120)})` : ''}.`)
}

/** Read + parse one workbook of one chat: {workbook, revision}. Throws an XlsxError with a sentence for the person. */
export async function loadWorkbook({ desk, path, route, sid, now = Date.now }) {
  if (!desk || typeof desk.api !== 'function') throw new XlsxError('no-desktop', 'This Desktop cannot read files for plugins.')

  let result

  try {
    result = await desk.api({ ...route, path: `/api/fs/read-data-url?path=${encodeURIComponent(path)}&session_id=${encodeURIComponent(sid)}` })
  } catch (error) {
    throw xpReadError(error)
  }

  const bytes = xpBytes(typeof result === 'string' ? result : result?.dataUrl)

  if (!bytes) throw new XlsxError('read', 'The chat\'s server did not return the file.')
  if (bytes.length > XP_MAX_BYTES) throw new XlsxError('too-large', `This workbook is larger than ${XP_MAX_BYTES / (1024 * 1024)} MB, too large to preview here.`)

  const sha256 = (await xpSha256(bytes)) ?? `size-${bytes.length}`
  const workbook = XP_TEXT.test(path) ? openDelimited(bytes, path) : await openWorkbook(bytes)

  return { bytes, revision: { readAt: now(), sha256, size: bytes.length }, workbook }
}

/** Save the original file through Desktop's own save path for that chat (no size cap); else the bytes last read. */
export async function saveOriginal({ desk, doc, lastBytes, path, route, sid }) {
  if (desk && typeof desk.saveGatewayFile === 'function') {
    const res = await desk.saveGatewayFile({ ...route, path, sessionId: sid, suggestedName: xpBase(path) })

    return { note: res?.saved ? 'Saved.' : '', ok: !!res?.saved }
  }

  if (lastBytes && doc?.body && typeof URL?.createObjectURL === 'function') {
    const href = URL.createObjectURL(new Blob([lastBytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
    const a = doc.createElement('a')

    a.href = href
    a.download = xpBase(path)
    a.style.display = 'none'
    doc.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(href), 60_000)

    return { note: '', ok: true }
  }

  return { note: 'This Desktop cannot save the file from here: use the card\'s Download button.', ok: false }
}

/** The card's file as it is NOW (Desktop may reuse a card's DOM for another file): {card, path} or null. */
// An uploaded file in a sent message: Desktop's file chip (`[data-slot="aui_directive-chip"][data-ref="file"]`) carries the file's reference in
// data-directive-id (absolute, or relative to the chat's folder: the backend resolves it against that chat's session).
const XP_CHIP = '[data-slot="aui_directive-chip"][data-directive-id]'
const xpChipPath = el => {
  const id = el?.getAttribute?.('data-directive-id') || ''
  const ref = el?.getAttribute?.('data-ref')

  return id && (ref === null || ref === undefined || ref === 'file') && XP_EXT.test(id) && id.length <= 2000 && !/[\n\r\0]/.test(id) ? id : null
}

/** The card's file as it is NOW (Desktop may reuse a card's DOM for another file): {card, path} or null. */
export function currentCard(card) {
  if (!card || card.isConnected === false) return null

  if (card.matches?.(XP_CHIP)) {
    const path = xpChipPath(card)

    return path ? { card, path } : null
  }

  for (const el of card.children ?? []) {
    if (el.tagName === 'SPAN' && el.hasAttribute?.('title')) {
      const hit = workbookCardOf(el)

      return hit && hit.card === card ? { card, path: hit.path } : null
    }
  }

  return null
}

/** Watch the page for workbook cards and uploaded-file chips and add the View button. Returns dispose. */
export function installCardButtons({ doc, MutationObserverImpl, onOpen, log = () => {} }) {
  if (!doc?.body || !MutationObserverImpl) return () => {}

  const buttons = new WeakMap() // card -> its View button
  const owners = new WeakMap() // View button -> its card
  const lastAfter = new WeakMap() // shared host (a file-only message's edit button) -> the last View put after it, so order follows the chips
  let scheduled = null
  const makeButton = (card, className, tag = 'button') => {
    const btn = doc.createElement(tag)

    if (tag === 'button') btn.type = 'button'
    else {
      btn.setAttribute('role', 'button')
      btn.tabIndex = 0
    }

    btn.textContent = 'View'
    btn.title = 'Open this file read-only'
    btn.setAttribute('data-estmere-xlsx-open', '')
    btn.className = className
    const go = event => {
      event.preventDefault()
      event.stopPropagation()

      // the file the card shows at the moment of the click, never the one it showed when the button was added
      const now = currentCard(card)

      if (now) onOpen(now)
    }

    btn.addEventListener('click', go)
    btn.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') go(event)
    })
    buttons.set(card, btn)
    owners.set(btn, card)

    return btn
  }
  const scan = () => {
    scheduled = null

    // a card or chip Desktop reused for a file that is not a workbook loses its button
    for (const card of doc.querySelectorAll(`[${XP_DONE}]`)) {
      if (!currentCard(card)) {
        buttons.get(card)?.remove()
        card.removeAttribute(XP_DONE)
      }
    }

    // a button whose chip or card is gone (Desktop replaced it) goes too
    for (const btn of doc.querySelectorAll('[data-estmere-xlsx-open]')) {
      const card = owners.get(btn)

      if (!card || !card.isConnected || buttons.get(card) !== btn) btn.remove()
    }

    for (const span of doc.querySelectorAll('span[title]')) {
      const hit = workbookCardOf(span)

      if (!hit || hit.card.hasAttribute(XP_DONE)) continue

      hit.card.setAttribute(XP_DONE, '')
      hit.card.insertBefore(makeButton(hit.card, hit.anchor.className), hit.anchor)
    }

    // uploaded files in sent messages; never inside the viewer itself
    for (const chip of doc.querySelectorAll(XP_CHIP)) {
      if (chip.hasAttribute(XP_DONE) || !xpChipPath(chip) || chip.closest?.('[data-estmere-xlsx-viewer]')) continue

      chip.setAttribute(XP_DONE, '')

      // a chip can sit inside the message's edit button: put View after that button, never inside it (a click would open the editor)
      const host = chip.parentElement?.closest?.('button,[role="button"]') ?? chip
      const btn = makeButton(chip, 'estmere-xlsx-chip-view', 'span')

      if (host !== chip) {
        // several files share the message's edit button: each View names its file, in the chips' order
        const name = xpBase(xpChipPath(chip))

        btn.textContent = `View ${name}`
        btn.title = `Open ${name} read-only`

        const prev = lastAfter.get(host)

        ;(prev && prev.isConnected ? prev : host).insertAdjacentElement('afterend', btn)
        lastAfter.set(host, btn)
      } else host.insertAdjacentElement('afterend', btn)
    }
  }
  const schedule = () => {
    if (scheduled === null) scheduled = setTimeout(scan, 150)
  }
  const obs = new MutationObserverImpl(schedule)

  if (!doc.getElementById('estmere-xlsx-chip-css')) {
    const style = doc.createElement('style')

    style.id = 'estmere-xlsx-chip-css'
    style.textContent = '.estmere-xlsx-chip-view{display:inline-flex;align-items:center;margin-left:4px;padding:1px 7px;border-radius:6px;font-size:11px;line-height:16px;border:1px solid var(--ui-stroke-tertiary,rgba(0,0,0,.2));cursor:pointer;color:inherit;vertical-align:middle}.estmere-xlsx-chip-view:hover{background:rgba(127,127,127,.14)}'
    doc.head?.appendChild(style)
  }

  obs.observe(doc.body, { attributeFilter: ['title', 'data-directive-id'], attributes: true, childList: true, subtree: true })
  scan()
  log('xlsx-preview: watching for workbook cards and uploaded files')

  return () => {
    obs.disconnect()
    if (scheduled !== null) clearTimeout(scheduled)
    for (const b of doc.querySelectorAll('[data-estmere-xlsx-open]')) b.remove()
    for (const c of doc.querySelectorAll(`[${XP_DONE}]`)) c.removeAttribute(XP_DONE)
  }
}

/** Open one card's workbook in the viewer, scoped to the card's chat. The chat, its route and the card's file are checked again before every read and save
 *  (Refresh, Download): if focus moved to another chat, or the card now shows another file, nothing is read. */
export function openCard({ card, path, doc, host, desk, notify = () => {} }) {
  // Pinned at the click: the chat whose marker the card had, or (marker not drawn yet) the chat that was focused. Every later read is held to it, so a card
  // Desktop reuses for the same path in another chat, or a focus change while waiting, can never turn into a read of another chat's file.
  const get = atom => (atom && typeof atom.get === 'function' ? atom.get() : undefined)
  const st0 = host?.state ?? {}
  const clickChat = sessionOfCard(card, doc.body)
  const clickFocus = [get(st0.focusedStoredSessionId), get(st0.focusedSessionId), get(st0.activeSessionId)].filter(Boolean)
  let pinned = clickChat?.sid ?? null
  let closed = false

  const resolve = () => {
    const now = currentCard(card)

    if (!now || now.path !== path) throw new XlsxError('changed', 'This card now shows a different file. Close this and click View on it again.')

    const chat = sessionOfCard(card, doc.body)

    if (!chat) throw new XlsxError('no-chat', 'Which chat this file belongs to is not clear here, so it was not opened. Click into that chat and try again.')
    if (pinned ? chat.sid !== pinned : !clickFocus.some(id => id === chat.sid || id === chat.runtime)) {
      throw new XlsxError('moved', 'This card is now in a different chat. Close this and click View on it again.')
    }

    const route = routeForSession(host, chat)

    if (!route) throw new XlsxError('no-route', 'Click inside that chat first, then View again (it is not the focused chat, or its server is not known yet).')

    pinned = chat.sid

    return { route, sid: chat.sid }
  }

  // Right after a chat opens, Desktop can draw the file card before the chat's composer (and its marker) settles. Ask again for a moment before refusing.
  const resolveSoon = async () => {
    for (let waited = 0; ; waited += XP_SETTLE_STEP_MS) {
      if (closed) throw new XlsxError('closed', 'Closed.')

      try {
        return resolve()
      } catch (error) {
        if (waited >= XP_SETTLE_MS || error?.code === 'changed' || error?.code === 'moved') throw error
        await new Promise(r => setTimeout(r, XP_SETTLE_STEP_MS))
      }
    }
  }

  let lastBytes = null
  const viewer = openViewer({
    doc,
    download: async () => {
      let where

      try {
        where = resolve()
      } catch (error) {
        return { note: `${error.message} Or use the card's Download button.`, ok: false }
      }

      return saveOriginal({ desk, doc, lastBytes, path, ...where })
    },
    load: async () => {
      const got = await loadWorkbook({ desk, path, ...(await resolveSoon()) })

      lastBytes = got.bytes

      return got
    },
    name: xpBase(path),
    onClose: () => {
      closed = true
    }
  })

  viewer.ready.catch(error => notify(error))

  return viewer
}
