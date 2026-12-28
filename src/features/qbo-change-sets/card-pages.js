// What a QuickBooks card must not lose when the plugin is hot-reloaded (the signed updater can install a new plugin.js while a change-set card is
// being paged; Desktop disposes the old incarnation and loads the new one, and without this the card's place is gone).
//
// Two small records, kept on the window object under names that do not change between plugin versions, so the next incarnation in the SAME window finds
// them. Memory only: nothing is written to disk, localStorage or sessionStorage, and nothing survives closing or reloading the window.
//
//   pages  where the person was on a card (carousel item, bundle page), keyed by chat session id + approval request id + preview id. Capped (PAGES_KEPT,
//          oldest dropped) and aged out (PAGES_TTL_MS, the gateway's preview lifetime). A page stored for another request or preview is never used.
//          Nothing the person CONFIRMED is kept (the delete/void "are you sure" step): after a reload they click again.
//   guard  the QuickBooks write requests whose native card was hidden when the old incarnation was disposed. The next incarnation takes them (once, if they
//          are fresh) and keeps those native cards hidden and inert from its very first paint, until its own passes decide (store.adoptReloadGuard).

export const PAGES_KEY = '__estmereQboCardPages'
export const GUARD_KEY = '__estmereQboReloadGuard'
export const PAGES_KEPT = 16
export const PAGES_TTL_MS = 30 * 60 * 1000
export const GUARD_MAX_AGE_MS = 10 * 1000 // Desktop disposes and re-registers in one task; this only bounds a hand-over nobody took (a plain unload)
export const GUARD_KEPT = 64

const ID_RE = /^[A-Za-z0-9_.-]{1,120}$/
const isId = value => typeof value === 'string' && ID_RE.test(value)
const isIndex = value => Number.isInteger(value) && value >= 0 && value < 10000
const keyOf = (sessionId, requestId, previewId) => `${sessionId}\u0000${requestId}\u0000${previewId}`

/** @param {{holder?: object, now?: () => number, kept?: number, ttlMs?: number}} [deps] */
export function createCardPages({ holder = globalThis, now = Date.now, kept = PAGES_KEPT, ttlMs = PAGES_TTL_MS } = {}) {
  // The record is plain data ({v: 1, entries: [[key, {item, page, at}]]}), read defensively: another version of the plugin wrote it.
  const read = () => {
    const box = holder && holder[PAGES_KEY]
    const entries = box && box.v === 1 && Array.isArray(box.entries) ? box.entries : []

    return entries.filter(e => Array.isArray(e) && typeof e[0] === 'string' && e[1] && typeof e[1] === 'object' && Number.isFinite(e[1].at) && now() - e[1].at < ttlMs)
  }
  const write = entries => {
    try {
      if (holder) holder[PAGES_KEY] = { entries: entries.slice(-kept), v: 1 }
    } catch {
      // a frozen or missing window: the card simply opens on its first page after a reload
    }
  }

  return {
    /** Where the person was on this card ({item, page}), or null. Only for the very same chat, request and preview. */
    get(sessionId, requestId, previewId) {
      if (!isId(sessionId) || !isId(requestId) || !isId(previewId)) return null

      const hit = read().find(([key]) => key === keyOf(sessionId, requestId, previewId))

      if (!hit) return null

      return { item: isIndex(hit[1].item) ? hit[1].item : 0, page: isIndex(hit[1].page) ? hit[1].page : 0 }
    },

    /** Note where the person is now (`at` is merged with what was there: {item} or {page}). */
    set(sessionId, requestId, previewId, at) {
      if (!isId(sessionId) || !isId(requestId) || !isId(previewId) || !at || typeof at !== 'object') return

      const key = keyOf(sessionId, requestId, previewId)
      const entries = read()
      const prev = entries.find(([k]) => k === key)?.[1] ?? {}
      const next = { at: now(), item: isIndex(at.item) ? at.item : isIndex(prev.item) ? prev.item : 0, page: isIndex(at.page) ? at.page : isIndex(prev.page) ? prev.page : 0 }

      write([...entries.filter(([k]) => k !== key), [key, next]])
    },

    /** The request was answered: its place is no longer needed. */
    forget(sessionId, requestId) {
      const prefix = `${sessionId}\u0000${requestId}\u0000`

      write(read().filter(([key]) => !key.startsWith(prefix)))
    },

    size: () => read().length
  }
}

/** The old incarnation, while being disposed: leave the requests whose native card it was hiding. */
export function leaveReloadGuard(keys, { holder = globalThis, now = Date.now } = {}) {
  const list = (Array.isArray(keys) ? keys : []).filter(k => k && isId(k.sessionId) && isId(k.requestId)).slice(0, GUARD_KEPT).map(k => ({ requestId: k.requestId, sessionId: k.sessionId }))

  try {
    if (holder) holder[GUARD_KEY] = { at: now(), keys: list, v: 1 }
  } catch {
    // nothing to hand over: the next incarnation hides them after its first pass instead
  }
}

/** The new incarnation, while registering: take what the old one left (once), if it was left recently. */
export function takeReloadGuard({ holder = globalThis, now = Date.now, maxAgeMs = GUARD_MAX_AGE_MS } = {}) {
  const box = holder && holder[GUARD_KEY]

  try {
    if (holder) delete holder[GUARD_KEY]
  } catch {
    // read-only holder: the age check below still bounds it
  }

  if (!box || box.v !== 1 || !Number.isFinite(box.at) || now() - box.at > maxAgeMs || now() < box.at - 1000 || !Array.isArray(box.keys)) return []

  return box.keys.filter(k => k && isId(k.sessionId) && isId(k.requestId)).slice(0, GUARD_KEPT).map(k => ({ requestId: k.requestId, sessionId: k.sessionId }))
}
