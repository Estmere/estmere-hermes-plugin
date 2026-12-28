// Feature: QuickBooks change sets (ADR-0067). ONE card, and it is the approval.
//
// Where it lives: above the composer of the chat the approval belongs to (`composer.top`, whose contribution is told its own chat's session id by the app),
// so it is drawn from what Hermes is asking in THAT chat and what the gateway returned for the preview in THAT chat, with no help from the assistant's text.
// The assistant's `::estmere-changeset{…}` line is only a harmless fallback (one line, never a second card).
//
// Areas used (all present on the Desktop members run, v0.23.4): `ctx.onEvent('tool.complete' | 'tool.start')`, `composer.top` + `useComposerSession`, `host.request`,
// `host.profileRoutes` / `host.requestProfile` (to reach the connection a chat lives on when it is not the active one), and `TRANSCRIPT_DIRECTIVE_AREA`.
// Nothing here reaches the server except `approval.pending`, `approval.respond` and the read-only `session.events.since`, and, only when the person clicks the
// card's Preview PDF / Download CSV button, the read-only file read Desktop's own preview pane uses (reviewIo below).
import { installNativeHider } from './hide-native.js'
import { createStore } from './store.js'
import { reviewFor, reviewIo } from './review-files.js'
import { assess, cardOf, composerTopView, directiveView } from './ui.js'

const METHODS = new Set(['approval.pending', 'approval.respond', 'session.events.since'])

/** @param {{ctx: any, sdk: any}} deps */
function registerQboChangeSets({ ctx, sdk }) {
  const host = sdk.host
  const canCompose = typeof sdk.useComposerSession === 'function' && typeof sdk.COMPOSER_AREAS?.top === 'string'

  // An older Desktop without composer.top: do nothing, the native approval card is complete on its own.
  if (!canCompose || typeof host?.request !== 'function') {
    return
  }

  const store = createStore({
    // a preview the card cannot draw faithfully is never a card: its QuickBooks approval gets the fail-safe panel (Reject only), never the native card
    canDraw: wire => assess(cardOf(wire)).ok,
    gatewayOpen: () => {
      const state = host?.state?.gateway?.get?.()

      return state === undefined || state === 'open'
    },
    request: (route, method, params) => {
      if (!METHODS.has(method)) {
        return Promise.reject(new Error(`estmere: ${method} is not one of this plugin's calls`))
      }

      if (route && route.active) {
        return host.request(method, params)
      }

      return typeof host.requestProfile === 'function' ? host.requestProfile(route, method, params) : Promise.reject(new Error('no route to that connection on this Desktop'))
    },
    // The route record of the active gateway right now: an approval is pinned to the connection that answered for it, and answers nothing if the app's active gateway has since changed.
    activeRoute: () => ({ active: true, connectionId: typeof host.activeConnectionId === 'function' ? (host.activeConnectionId() ?? null) : null }),
    routes: async () => (typeof host.profileRoutes === 'function' ? ((await host.profileRoutes()) ?? []) : [])
  })

  // A hot reload or an unload must stop this store: an old one still holding a decision would answer an approval after the new one took over.
  ctx.onDispose(() => store.dispose())
  // A hot reload (the signed updater installing a new plugin.js, Dec 28): Desktop disposes the old incarnation and registers this one in the same task, so
  // the QuickBooks write cards the old one was hiding are hidden and inert again before anything is painted, and their chats are read again now (the card
  // comes back by itself from approval.pending + the chat's replay, on the page the person was viewing). Nothing is answered by a reload.
  store.adoptReloadGuard()
  ctx.onDispose(installNativeHider({ store }))

  ctx.onEvent('tool.complete', event => {
    store.ingest(event)
  })

  // The QuickBooks write starting in a chat: its approval is coming, so that chat is watched even when this window missed its preview event.
  ctx.onEvent('tool.start', event => {
    store.started(event)
  })

  // The approval itself being asked (Desktop 1.0.x hands plugins the canonical `approval.request` event before its own dispatch): look at that chat now.
  ctx.onEvent('approval.request', event => {
    store.asked(event)
  })

  const contributions = [{ area: sdk.COMPOSER_AREAS.top, id: 'changeset-card', render: composerTopView(store, sdk.useComposerSession, (sid, previewId, set) => reviewFor(store, sid2 => reviewIo(store, sdk, sid2), sid, previewId, set)) }]

  if (typeof sdk.TRANSCRIPT_DIRECTIVE_AREA === 'string') {
    const views = directiveView(store)

    contributions.push({ area: sdk.TRANSCRIPT_DIRECTIVE_AREA, data: { name: 'estmere-changeset', render: props => views.single({ attrs: props.attrs }) }, id: 'changeset' })
  }

  ctx.registerMany(contributions)
}

export const qboChangeSetsFeature = { id: 'qbo-change-sets', register: registerQboChangeSets }
