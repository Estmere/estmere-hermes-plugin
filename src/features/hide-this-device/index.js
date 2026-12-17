// Feature: hide "This device" so members only see their Estmere server.
//
// Hermes Desktop always keeps a This device (local backend) entry beside the member's server workspace and offers no setting or plugin surface to remove it
// from its pickers (v0.23.4). People clicked it by mistake. This feature:
//   * hides This device's entries in the sidebar rail, the statusbar machine picker, the Sessions "Gateway & profile" grouping and the terminal "New terminal
//     on" menu, with one <style> element (rules in model.js), only while at least one non-local connection exists and the window is not on This device;
//   * when the window IS on This device and a server exists, shows one notice naming the server with a "Switch to <server>" button (`host.ensureAgent`, an SDK
//     call; nothing is written to gateway-connections.json or connection.json, and nothing is switched without the person's click);
//   * fails safe: no server, no `host.connections`, a failed registry read, or none of the known Desktop elements in the page = hide nothing (logged once).
// Settings -> Machines still lists This device (not touched).
import { ANCHORS, decide, hideCss, localIds } from './model.js'

const NOTICE_ID = 'estmere-this-device'
const REFRESH_MS = 60_000
const ANCHOR_GRACE_MS = 30_000

/** @param {{host: any, document?: Document|null, MutationObserverImpl?: any, timers?: any, log?: (msg: string) => void}} deps  @returns {() => void} dispose */
export function installThisDeviceHider({
  host,
  document: doc = typeof document === 'undefined' ? null : document,
  MutationObserverImpl = typeof MutationObserver === 'undefined' ? null : MutationObserver,
  timers = globalThis,
  log = msg => console.warn(`[estmere] ${msg}`)
}) {
  const logged = new Set()
  const once = (key, msg) => {
    if (!logged.has(key)) {
      logged.add(key)
      log(msg)
    }
  }

  if (!doc || typeof host?.connections !== 'function') {
    once('sdk', 'this-device: this Desktop has no connection registry for plugins; This device stays visible')

    return () => {}
  }

  const style = doc.createElement('style')

  style.setAttribute('data-estmere-hide-this-device', '')
  doc.head.appendChild(style)

  let connections = null
  let anchorsSeen = false
  let noticeShown = false
  let disposed = false
  let generation = 0

  const activeId = () => {
    const atomValue = host.state?.connectionId?.get?.()

    if (atomValue !== undefined) return atomValue ?? null

    return typeof host.activeConnectionId === 'function' ? (host.activeConnectionId() ?? null) : null
  }

  const findAnchors = () => {
    if (!anchorsSeen) anchorsSeen = ANCHORS.some(selector => doc.querySelector(selector))

    return anchorsSeen
  }

  const notice = server => {
    if (typeof host.notify !== 'function') return

    host.notify({
      action: {
        label: `Switch to ${server.label || 'your Estmere workspace'}`,
        onClick: () => {
          Promise.resolve()
            .then(() => host.ensureAgent(server.id, 'default'))
            .catch(error => once(`switch:${String(error?.message ?? error)}`, `this-device: switching to ${server.id} failed: ${error?.message ?? error}`))
        }
      },
      id: NOTICE_ID,
      kind: 'warning',
      message: `You are on This device. Your Estmere workspace is ${server.label || 'your server'}.`
    })
  }

  const clearNotice = () => {
    // The SDK has no dismiss: re-post the same id with a 1 ms lifetime so the app's own timer removes it.
    if (typeof host.notify === 'function') host.notify({ durationMs: 1, id: NOTICE_ID, kind: 'info', message: '' })
  }

  const apply = () => {
    if (disposed) return

    const plan = connections ? decide({ activeConnectionId: activeId(), connections }) : { hide: false, notice: false, server: null }
    const anchors = plan.hide && findAnchors()

    style.textContent = plan.hide && anchors ? hideCss(localIds(connections)) : ''

    if (plan.notice && !noticeShown) {
      noticeShown = true
      notice(plan.server)
    } else if (!plan.notice && noticeShown) {
      noticeShown = false
      clearNotice()
    }
  }

  const refresh = async () => {
    const mine = ++generation

    try {
      const rows = await host.connections()

      if (mine !== generation || disposed) return
      connections = Array.isArray(rows) ? rows : []
    } catch (error) {
      if (mine !== generation || disposed) return
      connections = null
      once('read', `this-device: could not read the connection list (${error?.message ?? error}); This device stays visible`)
    }

    apply()
  }

  // Desktop draws its sidebar after the plugin loads: watch for the known elements until one appears, then stop watching.
  const observer = MutationObserverImpl
    ? new MutationObserverImpl(() => {
        if (findAnchors()) {
          observer.disconnect()
          apply()
        }
      })
    : null

  observer?.observe(doc.body, { childList: true, subtree: true })

  const grace = timers.setTimeout(() => {
    if (!findAnchors() && connections && decide({ activeConnectionId: activeId(), connections }).hide) {
      once('anchors', `this-device: none of ${ANCHORS.join(', ')} is in the page (Desktop markup changed?); This device stays visible`)
    }
  }, ANCHOR_GRACE_MS)

  const unlisten = typeof host.state?.connectionId?.listen === 'function' ? host.state.connectionId.listen(() => void refresh()) : () => {}
  const tick = timers.setInterval(() => void refresh(), REFRESH_MS)

  void refresh()

  return () => {
    disposed = true
    unlisten()
    observer?.disconnect()
    timers.clearTimeout(grace)
    timers.clearInterval(tick)
    style.remove()
    if (noticeShown) clearNotice()
  }
}

/** @param {{ctx: any, sdk: any}} deps */
function registerThisDevice({ ctx, sdk }) {
  ctx.onDispose(installThisDeviceHider({ host: sdk.host }))
}

export const thisDeviceFeature = { id: 'hide-this-device', register: registerThisDevice }
