// hide-this-device: members see only their Estmere server. The rules (model.js) and the installer (index.js) with a fake host and a tiny fake document.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { installThisDeviceHider } from '../../src/features/hide-this-device/index.js'
import { ANCHORS, decide, hideSelectors, KEEP_THIS_DEVICE_HOSTS, keepsThisDevice, localIds, pickServer } from '../../src/features/hide-this-device/model.js'

const LOCAL = { id: 'local', kind: 'local', label: 'This device' }
const SERVER = { id: 'estmere-ws', kind: 'remote', label: 'member-ai.example.com', primary: true }

/** A document that knows which of the anchor selectors are present, and keeps the <style> elements appended to head. */
function fakeDocument(present = ANCHORS) {
  const styles = []
  const doc = {
    body: {},
    createElement: () => {
      const el = { attrs: {}, removed: false, textContent: '' }

      el.setAttribute = (k, v) => (el.attrs[k] = v)
      el.remove = () => (el.removed = true)

      return el
    },
    head: { appendChild: el => styles.push(el) },
    present: new Set(present),
    querySelector: sel => (doc.present.has(sel) ? {} : null),
    styles
  }

  return doc
}

class FakeObserver {
  static last = null
  constructor(cb) {
    this.cb = cb
    FakeObserver.last = this
  }
  observe() {}
  disconnect() {
    this.off = true
  }
}

function fakeHost({ connections = [LOCAL, SERVER], active = 'estmere-ws', fail = false } = {}) {
  const listeners = new Set()
  const host = {
    active,
    connections: async () => {
      if (fail) throw new Error('registry down')

      return host.rows
    },
    ensured: [],
    ensureAgent: async (id, profile) => {
      host.ensured.push([id, profile])
      host.setActive(id)
    },
    notices: [],
    notify: n => host.notices.push(n),
    rows: connections,
    setActive: id => {
      host.active = id
      listeners.forEach(f => f(id))
    },
    state: { connectionId: { get: () => host.active, listen: f => (listeners.add(f), () => listeners.delete(f)) } }
  }

  return host
}

const timers = { clearInterval() {}, clearTimeout() {}, setInterval: () => 0, setTimeout: (fn, ms) => ((timers.pending = fn), ms) }
const flush = () => new Promise(resolve => setTimeout(resolve, 0))

function install(opts = {}) {
  const doc = opts.doc ?? fakeDocument()
  const host = opts.host ?? fakeHost()
  const logs = []
  const dispose = installThisDeviceHider({ MutationObserverImpl: FakeObserver, document: doc, host, log: m => logs.push(m), timers })

  return { dispose, doc, host, logs, style: doc.styles[0] }
}

// ---- rules ----------------------------------------------------------------------------------------------------------------------------

test('pickServer: the primary non-local connection, else the first non-local one, never This device', () => {
  assert.equal(pickServer([LOCAL, SERVER]).id, 'estmere-ws')
  assert.equal(pickServer([LOCAL, { id: 'a', kind: 'remote', label: 'A' }, { id: 'b', kind: 'cloud', label: 'B', primary: true }]).id, 'b')
  assert.equal(pickServer([{ ...LOCAL, primary: true }, { id: 'a', kind: 'remote', label: 'A' }]).id, 'a')
  assert.equal(pickServer([LOCAL]), null)
  assert.equal(pickServer(undefined), null)
})

test('every hide rule names This device (its id or the local kind), never another connection', () => {
  const selectors = hideSelectors(localIds([LOCAL, SERVER]))

  assert.ok(selectors.length >= 7)
  for (const s of selectors) {
    assert.ok(s.includes('"local"') || s.includes('["gateway","local"]'), s)
    assert.ok(!s.includes('estmere-ws'), s)
  }
})

test('decide: hide only with a server and off This device; notice on This device', () => {
  assert.deepEqual(decide({ activeConnectionId: 'estmere-ws', connections: [LOCAL, SERVER] }), { hide: true, notice: false, server: SERVER })
  assert.deepEqual(decide({ activeConnectionId: 'local', connections: [LOCAL, SERVER] }), { hide: false, notice: true, server: SERVER })
  assert.deepEqual(decide({ activeConnectionId: 'local', connections: [LOCAL] }), { hide: false, notice: false, server: null })
})

// ---- the installer (the four acceptance cases) ----------------------------------------------------------------------------------------

test('hides This device when a remote connection exists', async () => {
  const { dispose, style } = install()

  await flush()
  assert.match(style.textContent, /\[data-slot="profile-rail-gateway"\]\[data-active="false"\]\[data-connection-id="local"\] \{ display: none !important; \}/)
  assert.match(style.textContent, /data-gateway-section='\["gateway","local"\]'/)
  assert.match(style.textContent, /\[data-terminal-gateway="local"\]/)
  assert.match(style.textContent, /dropdown-menu-radio-item"\]:has\(\[data-slot="connection-glyph"\]\[data-connection-kind="local"\]\)/)
  assert.ok(!style.textContent.includes('estmere-ws'))
  dispose()
  assert.equal(style.removed, true)
})

test('hides nothing when only This device exists', async () => {
  const { logs, style } = install({ host: fakeHost({ active: 'local', connections: [LOCAL] }) })

  await flush()
  assert.equal(style.textContent, '')
  assert.deepEqual(logs, [])
})

test('hides nothing when the known Desktop elements are absent, and says so once', async () => {
  const { logs, style } = install({ doc: fakeDocument([]) })

  await flush()
  assert.equal(style.textContent, '')
  timers.pending()
  timers.pending()
  assert.equal(logs.length, 1)
  assert.match(logs[0], /Desktop markup changed/)
})

test('starts hiding once Desktop draws its sidebar after the plugin loaded', async () => {
  const doc = fakeDocument([])
  const { style } = install({ doc })

  await flush()
  assert.equal(style.textContent, '')
  doc.present.add(ANCHORS[0])
  FakeObserver.last.cb()
  assert.match(style.textContent, /display: none/)
  assert.equal(FakeObserver.last.off, true)
})

test('hides nothing (and logs once) when the connection list cannot be read, or the SDK has none', async () => {
  const failing = install({ host: fakeHost({ fail: true }) })

  await flush()
  assert.equal(failing.style.textContent, '')
  assert.equal(failing.logs.length, 1)

  const logs = []

  installThisDeviceHider({ document: fakeDocument(), host: { state: {} }, log: m => logs.push(m), timers })
  assert.equal(logs.length, 1)
})

test('on This device: shows everything, posts ONE notice naming the server, and its button switches back via host.ensureAgent', async () => {
  const host = fakeHost({ active: 'local' })
  const { style } = install({ host })

  await flush()
  assert.equal(style.textContent, '')
  assert.equal(host.notices.length, 1)
  assert.equal(host.notices[0].kind, 'warning')
  assert.match(host.notices[0].message, /This device.*member-ai\.example\.com/)
  assert.equal(host.notices[0].action.label, 'Switch to member-ai.example.com')

  host.notices[0].action.onClick()
  await flush()
  await flush()
  assert.deepEqual(host.ensured, [['estmere-ws', 'default']])
  // Back on the server: the notice is cleared (same id, 1 ms) and This device is hidden again.
  assert.equal(host.notices.length, 2)
  assert.deepEqual([host.notices[1].id, host.notices[1].durationMs], [host.notices[0].id, 1])
  assert.match(style.textContent, /display: none/)
})

test('never switches by itself and never posts the notice twice for one visit to This device', async () => {
  const host = fakeHost({ active: 'local' })

  install({ host })
  await flush()
  host.setActive('local')
  await flush()
  assert.equal(host.notices.length, 1)
  assert.deepEqual(host.ensured, [])
})

// ---- 0.1.13: seats on KEEP_THIS_DEVICE_HOSTS keep This device (RJ 2026-12-17) ----------------------------------------------------------

const seat = (id, host) => ({ id, kind: 'remote', label: host, url: `https://${host}` })

test('the keep list is exactly RJ and Sebastian', () => {
  assert.deepEqual(KEEP_THIS_DEVICE_HOSTS, ['rj-ai.estmere.com', 'sebastian-ai.estmere.com'])
})

test('an allowlisted seat hides nothing and shows no notice, on the server or on This device', () => {
  for (const host of ['rj-ai.estmere.com', 'sebastian-ai.estmere.com', 'RJ-AI.Estmere.com']) {
    const connections = [LOCAL, { ...seat('estmere-ws', host), primary: true }]

    assert.equal(keepsThisDevice(connections), true, host)
    assert.deepEqual(decide({ activeConnectionId: 'estmere-ws', connections }), { hide: false, notice: false, server: null })
    assert.deepEqual(decide({ activeConnectionId: 'local', connections }), { hide: false, notice: false, server: null })
  }
})

test("RJ's real Mac registry (local, vps personal-vps.rjewing.com, estmere-rj rj-ai.estmere.com): nothing hidden, no notice, whichever is active", async () => {
  const rows = [LOCAL, seat('vps', 'personal-vps.rjewing.com'), seat('estmere-rj', 'rj-ai.estmere.com')]

  for (const active of ['local', 'vps', 'estmere-rj']) {
    assert.deepEqual(decide({ activeConnectionId: active, connections: rows }), { hide: false, notice: false, server: null }, active)

    const host = fakeHost({ active, connections: rows })
    const { style } = install({ host })

    await flush()
    assert.equal(style.textContent, '', active)
    assert.deepEqual(host.notices, [], active)
  }
})

test('a seat not on the list keeps the 0.1.12 behavior (hide on the server, notice on This device)', async () => {
  const connections = [LOCAL, { ...seat('estmere-ws', 'misty-ai.estmere.com'), primary: true }]

  assert.equal(decide({ activeConnectionId: 'estmere-ws', connections }).hide, true)
  assert.equal(decide({ activeConnectionId: 'local', connections }).notice, true)

  const { style } = install({ host: fakeHost({ connections }) })

  await flush()
  assert.match(style.textContent, /display: none/)
})

test('lookalike hosts do not count: still hidden', () => {
  for (const host of ['rj-ai.estmere.com.evil.com', 'xrj-ai.estmere.com', 'rj-ai.estmere.co', 'evil.com/rj-ai.estmere.com']) {
    const connections = [LOCAL, { ...seat('estmere-ws', host), primary: true }]

    assert.equal(keepsThisDevice(connections), false, host)
    assert.equal(decide({ activeConnectionId: 'estmere-ws', connections }).hide, true, host)
  }
  // a userinfo trick: the host is evil.com
  assert.equal(keepsThisDevice([LOCAL, { id: 'x', kind: 'remote', label: 'x', url: 'https://rj-ai.estmere.com@evil.com' }]), false)
  assert.equal(keepsThisDevice([LOCAL, { id: 'x', kind: 'remote', label: 'x', url: 'not a url' }]), false)
})
