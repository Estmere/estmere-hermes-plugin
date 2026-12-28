// Feature registration for xlsx-preview (see cards.js for what it does and why it is scoped the way it is).
import { createElement as h } from 'react'

import { installCardButtons, openCard, XP_MARK, XP_RUNTIME } from './cards.js'

function registerXlsxPreview({ ctx, sdk }) {
  const doc = typeof document === 'undefined' ? null : document
  const desk = typeof window === 'undefined' ? undefined : window.hermesDesktop
  const canMark = typeof sdk.useComposerSession === 'function' && typeof sdk.COMPOSER_AREAS?.top === 'string'

  if (!doc || !canMark || typeof MutationObserver === 'undefined') return

  // one hidden marker per chat view: the chat's durable id (Desktop's own file reads use storedId || runtimeId)
  const Marker = () => {
    const info = sdk.useComposerSession() ?? {}
    const sid = info.storedSessionId || info.sessionId

    return sid ? h('span', { [XP_MARK]: sid, [XP_RUNTIME]: info.sessionId || sid, hidden: true }) : null
  }

  ctx.register({ area: sdk.COMPOSER_AREAS.top, id: 'xlsx-chat-marker', render: () => h(Marker) })

  let open = null

  ctx.onDispose(() => open?.close())
  ctx.onDispose(installCardButtons({
    doc,
    MutationObserverImpl: MutationObserver,
    onOpen: ({ card, path }) => {
      open?.close()
      open = openCard({ card, desk, doc, host: sdk.host, path })
    }
  }))
}

export const xlsxPreviewFeature = { id: 'xlsx-preview', register: registerXlsxPreview }
