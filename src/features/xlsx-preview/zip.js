// A read-only ZIP reader for one workbook: the central directory, then each named part inflated with the window's own `DecompressionStream('deflate-raw')`
// (Chromium/Electron and Node 18+). No dependency, no network, nothing written. Bounded: a part's declared and actual inflated size are both capped, and so is
// the total, so a zip bomb stops with a plain "too large" instead of hanging the window.

export const XZ_LIMITS = Object.freeze({ maxEntries: 4000, maxPartBytes: 64 * 1024 * 1024, maxTotalBytes: 160 * 1024 * 1024 })

export class XlsxError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

let xzCrcTable = null

function xzCrc32(bytes) {
  if (!xzCrcTable) {
    xzCrcTable = new Uint32Array(256)

    for (let n = 0; n < 256; n++) {
      let c = n

      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      xzCrcTable[n] = c >>> 0
    }
  }

  let crc = 0xffffffff

  for (let i = 0; i < bytes.length; i++) crc = xzCrcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)

  return (crc ^ 0xffffffff) >>> 0
}

const xzU16 = (b, o) => b[o] | (b[o + 1] << 8)
const xzU32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000

/** The entries of a ZIP archive: Map name -> {method, compressedSize, size, offset}. Throws XlsxError('not-zip') when it is not one. */
export function zipEntries(bytes, limits = XZ_LIMITS) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 22) throw new XlsxError('not-zip', 'This file is not a workbook (it is too short to be an .xlsx).')

  // end of central directory: the last 22..65557 bytes
  let eocd = -1

  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
      eocd = i
      break
    }
  }

  if (eocd < 0) throw new XlsxError('not-zip', 'This file is not a workbook (no .xlsx structure found).')

  const count = xzU16(bytes, eocd + 10)
  let at = xzU32(bytes, eocd + 16)

  if (count > limits.maxEntries) throw new XlsxError('too-large', 'This workbook has too many parts to preview.')

  const out = new Map()
  const dec = new TextDecoder()

  for (let n = 0; n < count; n++) {
    if (at + 46 > bytes.length || xzU32(bytes, at) !== 0x02014b50) throw new XlsxError('bad-zip', 'This workbook is damaged (its file table is broken).')

    const flags = xzU16(bytes, at + 8)
    const method = xzU16(bytes, at + 10)
    const crc = xzU32(bytes, at + 16)
    const compressedSize = xzU32(bytes, at + 20)
    const size = xzU32(bytes, at + 24)
    const nameLen = xzU16(bytes, at + 28)
    const extraLen = xzU16(bytes, at + 30)
    const commentLen = xzU16(bytes, at + 32)
    const offset = xzU32(bytes, at + 42)
    const name = dec.decode(bytes.subarray(at + 46, at + 46 + nameLen))

    if (flags & 1) throw new XlsxError('encrypted', 'This workbook is password-protected, so it cannot be previewed.')
    out.set(name.replace(/^\/+/, ''), { compressedSize, crc, method, offset, size })
    at += 46 + nameLen + extraLen + commentLen
  }

  return out
}

async function xzInflateRaw(data, cap) {
  if (typeof DecompressionStream !== 'function') throw new XlsxError('no-inflate', 'This Desktop cannot unpack a workbook (no DecompressionStream).')

  const source = typeof ReadableStream === 'function'
    ? new ReadableStream({ start(c) { c.enqueue(data); c.close() } })
    : new Blob([data]).stream()
  const stream = source.pipeThrough(new DecompressionStream('deflate-raw'))
  const reader = stream.getReader()
  const chunks = []
  let total = 0

  for (;;) {
    let step

    try {
      step = await reader.read()
    } catch {
      throw new XlsxError('bad-zip', 'This workbook is damaged (a part could not be unpacked).')
    }

    const { done, value } = step

    if (done) break
    total += value.length

    if (total > cap) {
      await reader.cancel().catch(() => {})
      throw new XlsxError('too-large', 'This workbook unpacks to more than this preview can hold. Download it to open it in Excel.')
    }

    chunks.push(value)
  }

  const out = new Uint8Array(total)
  let o = 0

  for (const c of chunks) {
    out.set(c, o)
    o += c.length
  }

  return out
}

/** A reader over one archive: has(name), text(name) -> string | null (inflated, size-capped, running total capped). */
export function openZip(bytes, limits = XZ_LIMITS) {
  const entries = zipEntries(bytes, limits)
  let used = 0

  async function raw(name) {
    const e = entries.get(name)

    if (!e) return null
    if (e.size > limits.maxPartBytes || used + e.size > limits.maxTotalBytes) {
      throw new XlsxError('too-large', 'This workbook unpacks to more than this preview can hold. Download it to open it in Excel.')
    }

    const o = e.offset

    if (o + 30 > bytes.length || xzU32(bytes, o) !== 0x04034b50) throw new XlsxError('bad-zip', 'This workbook is damaged (a part is missing).')

    const start = o + 30 + xzU16(bytes, o + 26) + xzU16(bytes, o + 28)
    if (start + e.compressedSize > bytes.length) throw new XlsxError('bad-zip', 'This workbook is damaged (a part is cut short).')

    const data = bytes.subarray(start, start + e.compressedSize)
    let out

    if (e.method === 0) out = data
    else if (e.method === 8) out = await xzInflateRaw(data, Math.min(limits.maxPartBytes, limits.maxTotalBytes - used))
    else throw new XlsxError('bad-zip', 'This workbook uses a compression this preview does not read.')

    // a damaged part never shows as data: its length and CRC-32 must be what the file table says
    if (out.length !== e.size || xzCrc32(out) !== e.crc) throw new XlsxError('bad-zip', 'This workbook is damaged (a part does not match its checksum).')

    used += out.length

    return out
  }

  return {
    has: name => entries.has(name),
    names: () => [...entries.keys()],
    async text(name) {
      const b = await raw(name)

      return b === null ? null : new TextDecoder().decode(b)
    }
  }
}
