// The review PDF and CSV of a summarized QuickBooks preview (gateway qbo_review_files, Dec 22): open the PDF and save the CSV from the approval card.
//
// The gateway's preview result names the two files it staged (`review_files.{pdf,csv}`: fetch_id, name, size, SHA-256) but never sends their bytes. The agent
// downloads them into the chat's workspace with `estie_fetch.py <fetch_id>`, which checks the SHA-256 and prints one JSON line {outcome, path, name, size,
// sha256}. This module reads those lines from the chat's own `tool.complete` events (live or from `session.events.since`), and when the person clicks:
//   1. finds a saved file of THIS chat whose reported SHA-256 is the one the gateway gave for this preview (else: "ask the agent to fetch it first"),
//   2. reads its bytes from the chat's backend (`/api/fs/read-data-url`, the route Desktop's own preview pane reads a MEDIA: file with),
//   3. hashes those bytes with WebCrypto and refuses to open or save anything whose SHA-256 is not the preview's,
//   4. shows the PDF in Desktop's preview pane from exactly those bytes (`openPreview` with an in-memory snapshot, no workspace path to reload), or saves
//      exactly those bytes as the CSV (a blob download, which Desktop routes to its save dialog).
// Pure apart from the `io` functions the feature hands in, so it is tested in plain Node.

const RF_FETCH_ID = /^[A-Za-z0-9_-]{8,120}$/
const RF_SHA = /^[0-9a-f]{64}$/
const RF_FP = /^[0-9a-f]{12}$/
const RF_MAX_SCAN = 200_000
const RF_MAX_FETCHED = 24
export const REVIEW_KINDS = Object.freeze(['pdf', 'csv'])
const RF_MIME = { csv: 'text/csv', pdf: 'application/pdf' }
const rfObj = value => !!value && typeof value === 'object' && !Array.isArray(value)

/** `review_files` of a preview result, checked against the preview's set fingerprint: per kind a file ({fetchId, name, size, sha256, pages, rows}), the
 *  gateway's own "not available" note ({unavailable, message}), or null. null overall when the result names no review files at all. */
export function reviewFilesOf(raw, fingerprint) {
  if (!rfObj(raw) || !RF_FP.test(fingerprint || '')) return null

  const out = { csv: null, expiresIn: Number.isInteger(raw.expires_in_seconds) && raw.expires_in_seconds > 0 ? raw.expires_in_seconds : null, pdf: null }

  for (const kind of REVIEW_KINDS) {
    const f = raw[kind]

    if (!rfObj(f)) continue

    if (typeof f.unavailable === 'string') {
      out[kind] = { unavailable: f.unavailable.slice(0, 80), message: typeof f.message === 'string' ? f.message.slice(0, 300) : '' }
    } else if (RF_FETCH_ID.test(f.fetch_id || '') && f.name === `qbo-preview-${fingerprint}.${kind}` && Number.isInteger(f.size) && f.size > 0 && RF_SHA.test(f.sha256 || '')
      && f.mime_type === RF_MIME[kind]) {
      out[kind] = { fetchId: f.fetch_id, kind, name: f.name, pages: Number.isInteger(f.pages) ? f.pages : null, rows: Number.isInteger(f.rows) ? f.rows : null, sha256: f.sha256, size: f.size }
    }
  }

  return out.pdf || out.csv ? out : null
}

// The texts a tool result carries: the result itself, and when it is (or holds) a JSON object, its output/stdout/content strings (the terminal tool returns
// `{"output": "...", "exit_code": 0}`). Bounded.
function rfTexts(result, out = [], depth = 0) {
  if (depth > 3 || out.length > 8) return out

  if (typeof result === 'string') {
    const s = result.slice(0, RF_MAX_SCAN)

    out.push(s)

    if (/^\s*\{/.test(s)) {
      try {
        rfTexts(JSON.parse(s), out, depth + 1)
      } catch {
        // not JSON: the text itself was kept
      }
    }
  } else if (rfObj(result)) {
    for (const key of ['output', 'stdout', 'content', 'result']) {
      if (typeof result[key] === 'string') rfTexts(result[key], out, depth + 1)
    }
  }

  return out
}

/** The files `estie_fetch.py` reports it saved, in a `tool.complete` payload: [{path, name, size, sha256}]. Only its own success line shape is read. */
export function fetchedFilesIn(payload) {
  if (!rfObj(payload)) return []

  const found = []

  for (const text of rfTexts(payload.result)) {
    for (const line of text.split('\n')) {
      const at = line.search(/\{\s*"outcome"\s*:\s*"success"/)

      if (at < 0) continue

      let obj

      try {
        obj = JSON.parse(line.slice(at, line.lastIndexOf('}') + 1))
      } catch {
        continue
      }

      const { name, path, sha256, size } = obj ?? {}

      if (typeof path === 'string' && path.length <= 1000 && /^(\/|[A-Za-z]:[\\/])/.test(path) && !/[\n\r\0]/.test(path) && typeof name === 'string' && name.length <= 240
        && /\.(pdf|csv)$/i.test(name) && RF_SHA.test(sha256 || '') && Number.isInteger(size) && size > 0 && !found.some(f => f.path === path && f.sha256 === sha256)) {
        found.push({ name, path, sha256, size })
      }
    }
  }

  return found.slice(0, RF_MAX_FETCHED)
}

/** "724 KB" / "1.2 MB" for a button label. */
export function sizeText(bytes) {
  if (!Number.isInteger(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** The bytes of a `data:...;base64,` URL, or null. */
export function bytesOfDataUrl(url) {
  if (typeof url !== 'string') return null

  const m = /^data:[^,;]*(?:;[^,;]*)*;base64,([A-Za-z0-9+/=\s]*)$/.exec(url)

  if (!m) return null

  try {
    const bin = atob(m[1].replace(/\s+/g, ''))
    const out = new Uint8Array(bin.length)

    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)

    return out
  } catch {
    return null
  }
}

/** Lowercase hex SHA-256 of `bytes` (WebCrypto), or null when this window has no WebCrypto. */
export async function sha256Hex(bytes, subtle = globalThis.crypto?.subtle) {
  if (!subtle || typeof subtle.digest !== 'function') return null

  const digest = new Uint8Array(await subtle.digest('SHA-256', bytes))

  return Array.from(digest, b => b.toString(16).padStart(2, '0')).join('')
}

export const NOTES = Object.freeze({
  mismatch: kind => `The saved review ${kind.toUpperCase()} does not match this preview's fingerprint (SHA-256), so it was not opened. Ask the agent to fetch it again.`,
  missing: kind => `The review ${kind.toUpperCase()} is not in this chat's workspace yet. Ask the agent to fetch the review ${kind.toUpperCase()} first.`,
  fetchFailed: (kind, message) => `The review ${kind.toUpperCase()} could not be fetched from here${message ? ` (${message})` : ''}. Ask the agent to fetch it.`,
  noCrypto: 'This Desktop cannot check the file\'s SHA-256, so it was not opened.',
  noDesktop: 'This Desktop cannot open the file from here: ask the agent for it.',
  noRoute: 'This chat is not reachable from here right now.',
  readFailed: kind => `The review ${kind.toUpperCase()} could not be read from the workspace. Ask the agent to fetch it again.`,
  unavailable: (kind, message) => message || `The gateway could not make the review ${kind.toUpperCase()} for this preview. The card still covers every line.`
})

/**
 * Open the review PDF / save the review CSV of one preview, for one chat.
 * @param {object} a
 * @param {'pdf'|'csv'} a.kind
 * @param {object|null} a.file          the preview's review file of that kind (reviewFilesOf)
 * @param {() => Promise<Array<{path,name,size,sha256}>>} a.saved   the files estie_fetch.py reported in this chat (looked up again if needed)
 * @param {object} a.io  {read(path) -> data URL, openPdf({bytes, dataUrl, name, size}) -> bool, saveCsv({bytes, name}) -> bool, subtle?}: open and save get
 *                       only the bytes that were checked, never the path
 * @returns {Promise<{ok: boolean, note: string}>}
 */
export async function openReviewFile({ kind, file, saved, io }) {
  if (!file) return { note: NOTES.missing(kind), ok: false }
  if (file.unavailable) return { note: NOTES.unavailable(kind, file.message), ok: false }
  if (!io || typeof io.read !== 'function') return { note: NOTES.noDesktop, ok: false }

  let list = []

  try {
    list = (await saved()) ?? []
  } catch {
    list = []
  }

  let match = list.filter(f => f.sha256 === file.sha256)
  const named = list.filter(f => f.name === file.name)

  // RJ, Dec 26: not fetched by the agent yet: fetch it now through the seat's own route (member template 0.9.61), the same estie_fetch.py the agent runs.
  // Whatever it saves is checked below exactly like a file the agent saved: its bytes are read back and hashed against the preview's SHA-256.
  if (!match.length && typeof io.fetch === 'function') {
    let got = null

    try {
      got = await io.fetch(file)
    } catch (error) {
      return { note: NOTES.fetchFailed(kind, typeof error?.message === 'string' ? error.message.slice(0, 160) : ''), ok: false }
    }
    if (got && got.outcome === 'success' && typeof got.path === 'string' && got.sha256 === file.sha256 && got.name === file.name) match = [got]
    else if (got && got.outcome !== 'success') return { note: NOTES.fetchFailed(kind, typeof got.message === 'string' ? got.message.slice(0, 160) : ''), ok: false }
  }

  if (!match.length) return { note: named.length ? NOTES.mismatch(kind) : NOTES.missing(kind), ok: false }

  // the newest save with the preview's SHA-256; its bytes are hashed again here, so a file changed since estie_fetch.py checked it is refused
  const target = match[match.length - 1]
  let dataUrl

  try {
    dataUrl = await io.read(target.path)
  } catch {
    return { note: NOTES.readFailed(kind), ok: false }
  }

  const bytes = bytesOfDataUrl(dataUrl)

  if (!bytes) return { note: NOTES.readFailed(kind), ok: false }

  const hex = await sha256Hex(bytes, io.subtle ?? globalThis.crypto?.subtle)

  if (hex === null) return { note: NOTES.noCrypto, ok: false }
  if (hex !== file.sha256 || bytes.length !== file.size) return { note: NOTES.mismatch(kind), ok: false }

  // the bytes shown are the bytes just checked: the data URL is re-labelled with the file's own type
  const checked = `data:${RF_MIME[kind]};base64,${dataUrl.slice(dataUrl.indexOf(',') + 1)}`

  try {
    const done = kind === 'pdf' ? await io.openPdf({ bytes, dataUrl: checked, name: file.name, size: file.size }) : await io.saveCsv({ bytes, name: file.name })

    return done === false ? { note: NOTES.noDesktop, ok: false } : { note: kind === 'pdf' ? `Opened ${file.name} (SHA-256 checked).` : `Saved ${file.name} (SHA-256 checked).`, ok: true }
  } catch {
    return { note: NOTES.noDesktop, ok: false }
  }
}

// -- the review PDF / CSV of a summarized preview (0.1.19): read, open and save through what Desktop itself uses ------------------------------------------
//
// `window.hermesDesktop.api` + `/api/fs/read-data-url` is how Desktop's own preview pane reads a MEDIA: file from the chat's backend (lib/media.ts
// readOwnerMediaDataUrl; the same bridge on Desktop v0.23.4 and v1.0.x, routed and authenticated by the app's main process, local or remote). What opens or
// is saved is the checked bytes only: the PDF in Desktop's preview pane (`openPreview`, an SDK export since v1.0.0) as an in-memory snapshot (a blob: URL and
// the data URL, no workspace path, so a reload of the tab cannot swap in other bytes); the CSV, and the PDF on a Desktop without `openPreview`, as a blob
// download, which Desktop's `will-download` handler (v0.23.4 and v1.0.x) turns into its save dialog in Downloads. No new route, no new auth.
const rfRouteScope = route => ({
  ...(route && typeof route.connectionId === 'string' && route.connectionId ? { connectionId: route.connectionId } : {}),
  ...(route && !route.active && typeof route.profile === 'string' && route.profile ? { profile: route.profile } : {})
})

/** The review files of a set drawn on a card (any kind), and what its buttons do; null for a preview without review files. */
export function reviewFor(store, ioFor, sessionId, previewId, set) {
  // every kind of set (Dec 26): a bundle's and a row card's files are named by the set's (or bundle's) own fingerprint too
  const files = set ? reviewFilesOf(store.wire(previewId)?.reviewFiles, set.fingerprint) : null

  if (!files) return null

  const now = () => store.fetchedNow(sessionId)

  return {
    files,
    open: kind => openReviewFile({
      file: files[kind],
      io: ioFor(sessionId),
      kind,
      // a file not known here yet is looked for once more in the chat's replay (this window may have missed the agent's fetch)
      saved: () => store.fetchedFiles(sessionId, !now().some(f => f.sha256 === files[kind]?.sha256))
    }),
    saved: now()
  }
}

export function reviewIo(store, sdk, sid, desk = typeof window !== 'undefined' ? window.hermesDesktop : undefined, doc = typeof document !== 'undefined' ? document : undefined) {
  const route = store.routeOf(sid)

  if (!route || !desk || typeof desk.api !== 'function' || typeof URL?.createObjectURL !== 'function') return null

  const where = rfRouteScope(route)
  const blobUrl = (bytes, type) => URL.createObjectURL(new Blob([bytes], { type }))
  const download = (bytes, name, type) => {
    if (!doc?.body) return false

    const href = blobUrl(bytes, type)
    const a = doc.createElement('a')

    a.href = href
    a.download = name
    a.style.display = 'none'
    doc.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(href), 60_000)?.unref?.()

    return true
  }

  return {
    read: async path => {
      const ask = extra => desk.api({ ...where, path: `/api/fs/read-data-url?path=${encodeURIComponent(path)}${extra}` })
      let result

      try {
        result = await ask('')
      } catch (error) {
        // a sandboxed chat's /workspace path resolves only with its session
        result = await ask(`&session_id=${encodeURIComponent(sid)}`).catch(() => Promise.reject(error))
      }

      return typeof result === 'string' ? result : result?.dataUrl
    },
    openPdf: async ({ bytes, dataUrl, name, size }) => {
      if (typeof sdk.openPreview === 'function') {
        const url = blobUrl(bytes, 'application/pdf')

        sdk.openPreview({ byteSize: size, dataUrl, kind: 'file', label: name, mimeType: 'application/pdf', previewKind: 'pdf', source: name, transient: true, url })

        return true
      }

      return download(bytes, name, 'application/pdf')
    },
    saveCsv: async ({ bytes, name }) => download(bytes, name, 'text/csv'),
    // the seat's own route (member template 0.9.61): fetch one review file into this chat's workspace; answers {outcome, path, name, size, sha256}
    fetch: async file => {
      const query = `fetch_id=${encodeURIComponent(file.fetchId)}&name=${encodeURIComponent(file.name)}&sha256=${encodeURIComponent(file.sha256)}`
      const result = await desk.api({ ...where, path: `/api/plugins/estmere-member-context/review-file?${query}` })

      return typeof result === 'string' ? JSON.parse(result) : result
    }
  }
}
