// Feature: Double approval cards in words (RJ, Dec 20: "it doesn't tell me what it's actually changing ... not just ids that are computer language").
//
// When Hermes asks for the yes on a Double write that keeps a card, this draws ONE card above that chat's composer: what happens in a sentence, the client and
// month, each changed field as before -> after with people's names, and the exact call (ids) collapsed. It hides the native card for that request while it can
// answer, exactly as the QuickBooks card does (hide-native.js), and brings it back the moment it cannot.
//
// Areas used: `ctx.onEvent('tool.start' | 'tool.complete')`, `composer.top` + `useComposerSession`, `host.request` / `host.requestProfile`. Calls: only
// `approval.pending`, `approval.respond` and the read-only `session.events.since`.
import { installNativeHider } from '../qbo-change-sets/hide-native.js'
import { createDoubleStore } from './store.js'
import { doubleComposerTopView } from './ui.js'

const DOUBLE_METHODS = new Set(['approval.pending', 'approval.respond', 'session.events.since'])

/** @param {{ctx: any, sdk: any}} deps */
function registerDoubleCards({ ctx, sdk }) {
  const host = sdk.host

  if (typeof sdk.useComposerSession !== 'function' || typeof sdk.COMPOSER_AREAS?.top !== 'string' || typeof host?.request !== 'function') {
    return
  }

  const store = createDoubleStore({
    gatewayOpen: () => {
      const state = host?.state?.gateway?.get?.()

      return state === undefined || state === 'open'
    },
    request: (route, method, params) => {
      if (!DOUBLE_METHODS.has(method)) return Promise.reject(new Error(`estmere: ${method} is not one of this plugin's calls`))
      if (route && route.active) return host.request(method, params)

      return typeof host.requestProfile === 'function' ? host.requestProfile(route, method, params) : Promise.reject(new Error('no route to that connection on this Desktop'))
    },
    activeRoute: () => ({ active: true, connectionId: typeof host.activeConnectionId === 'function' ? (host.activeConnectionId() ?? null) : null }),
    routes: async () => (typeof host.profileRoutes === 'function' ? ((await host.profileRoutes()) ?? []) : [])
  })

  ctx.onDispose(() => store.dispose())
  ctx.onDispose(installNativeHider({ marker: 'data-estmere-replaced-double', store }))
  ctx.onEvent('tool.start', event => store.ingest(event))
  ctx.onEvent('tool.complete', event => store.ingest(event))
  ctx.registerMany([{ area: sdk.COMPOSER_AREAS.top, id: 'double-card', render: doubleComposerTopView(store, sdk.useComposerSession) }])
}

export const doubleCardsFeature = { id: 'double-cards', register: registerDoubleCards }
