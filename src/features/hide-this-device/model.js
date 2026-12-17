// Feature: members see only their Estmere server, not "This device" (the local backend Hermes Desktop always keeps).
//
// Pure rules, no DOM: which connection is "the server", and which CSS rules hide This device's entries. Desktop v0.23.4 has no plugin surface that removes
// a connection from its pickers (`sidebarNav.prefs` only hides nav rows), so the hiding is CSS keyed to attributes the app itself puts on those entries.
// Every rule is keyed to the local connection id (or the local connection kind) and only changes `display`: the remote workspace never matches any of them.

/** Desktop's id for This device (`LOCAL_CONNECTION_ID` in apps/shared/src/backend-scope.ts and electron/connection-registry.ts, v0.23.4). */
export const THIS_DEVICE_ID = 'local'

/**
 * Seats whose people use This device (RJ 2026-12-17): when ANY registered connection's URL host is one of these, nothing is hidden and no notice shows.
 * Exact host match, case-insensitive (no suffix match: `rj-ai.estmere.com.evil.com` and `xrj-ai.estmere.com` do not count). To add a person: add their
 * seat host here, then release a new version. `url` is on every `host.connections()` row in Desktop v0.23.4 (src/global.d.ts:1352, electron/main.ts:8307).
 */
export const KEEP_THIS_DEVICE_HOSTS = ['rj-ai.estmere.com', 'sebastian-ai.estmere.com']

const hostOf = url => {
  try {
    return new URL(String(url)).hostname.toLowerCase()
  } catch {
    return ''
  }
}

/** True when a connection points at a seat on KEEP_THIS_DEVICE_HOSTS. */
export const keepsThisDevice = connections =>
  (Array.isArray(connections) ? connections : []).some(c => c && typeof c.url === 'string' && KEEP_THIS_DEVICE_HOSTS.includes(hostOf(c.url)))

const isLocal = connection => connection?.kind === 'local' || connection?.id === THIS_DEVICE_ID
const isRow = connection => connection && typeof connection.id === 'string' && connection.id.trim() !== ''

/** The connection a member should be on: the primary when it is not This device, else the first non-local connection; null when there is none. */
export function pickServer(connections) {
  const remotes = (Array.isArray(connections) ? connections : []).filter(c => isRow(c) && !isLocal(c))

  return remotes.find(c => c.primary) ?? remotes[0] ?? null
}

/** The ids Desktop gives This device in this registry (normally just `local`). Only ids that are safe inside a CSS attribute string. */
export function localIds(connections) {
  const ids = new Set([THIS_DEVICE_ID])

  for (const c of Array.isArray(connections) ? connections : []) if (isRow(c) && c.kind === 'local' && /^[A-Za-z0-9_.:-]+$/.test(c.id)) ids.add(c.id)

  return [...ids]
}

/**
 * Elements whose presence says "this is the Desktop markup the rules were written for". When none is in the page, the feature hides nothing and logs once.
 *   profile-rail          sidebar profile/machine rail (app/chat/sidebar/profile-switcher.tsx)
 *   connection-switcher   statusbar machine picker (app/chat/sidebar/connection-switcher.tsx)
 *   profile-switcher      compact profile dropdown (app/chat/sidebar/profile-dropdown-switcher.tsx)
 */
export const ANCHORS = ['[data-slot="profile-rail"]', '[data-slot="connection-switcher"]', '[data-slot="profile-switcher"]']

/**
 * One selector per place This device shows up (Desktop v0.23.4, apps/desktop/src):
 *   1. the fleet rail's group of squares for This device         profile-switcher.tsx FleetRestGroup: data-slot="profile-rail-gateway" data-connection-id
 *   2. the rail's device glyph in front of that group            profile-switcher.tsx FleetDivider:   data-slot="profile-rail-divider" data-connection-id
 *   3. This device's section in the condensed rail dropdown       fleet-gateway-menu-group.tsx, slot "profile-dropdown-gateway"
 *   4. ... and in the compact profile dropdown                    fleet-gateway-menu-group.tsx, slot "profile-switcher-gateway"
 *   5. the statusbar machine picker row (a radio item, no id)     connection-switcher.tsx: the row holds ConnectionGlyph data-connection-kind="local"
 *   6. the Sessions "Gateway & profile" section for This device   gateway-groups.tsx: data-gateway-section = JSON.stringify(['gateway', id])
 *   7. the terminal "New terminal on" menu row                    rail-new-terminal.tsx: data-terminal-gateway = id
 * Each is a rule of its own: a selector one Chromium does not parse then drops only its own rule, never the others.
 */
export function hideSelectors(ids = [THIS_DEVICE_ID]) {
  const out = []

  for (const id of ids) {
    out.push(
      `[data-slot="profile-rail"] [data-slot="profile-rail-gateway"][data-active="false"][data-connection-id="${id}"]`,
      `[data-slot="profile-rail"] [data-slot="profile-rail-divider"][data-connection-id="${id}"]`,
      `[data-slot="profile-dropdown-gateway"][data-connection-id="${id}"]`,
      `[data-slot="profile-switcher-gateway"][data-connection-id="${id}"]`,
      `[data-gateway-section='${JSON.stringify(['gateway', id])}']`,
      `[data-terminal-gateway="${id}"]`
    )
  }

  out.push('[data-slot="dropdown-menu-radio-item"]:has([data-slot="connection-glyph"][data-connection-kind="local"])')

  return out
}

export const hideCss = ids => hideSelectors(ids).map(s => `${s} { display: none !important; }`).join('\n')

/**
 * What to do now.
 *   hide:   a server exists and the window is NOT on This device (on This device everything stays visible, so the person can see where they are).
 *   notice: the window is on This device and a server exists: point them to it.
 */
export function decide({ activeConnectionId, connections }) {
  const server = pickServer(connections)
  const onThisDevice = activeConnectionId === THIS_DEVICE_ID || (Array.isArray(connections) && connections.some(c => isLocal(c) && c.id === activeConnectionId))

  if (!server || keepsThisDevice(connections)) return { hide: false, notice: false, server: null }

  return { hide: !onThisDevice, notice: onThisDevice, server }
}
