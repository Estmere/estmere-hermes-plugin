// Hides the native approval card for the exact requests a mounted Estmere card has taken over, and for every QuickBooks write approval the store guards
// (fail safe: such a write is approved with only {preview_id, fingerprint}, so its native card never shows the change and must never be the approval).
// Nothing else: never a non-QuickBooks approval.
//
// How: one <style> element in the document head holds one rule per taken-over request,
//     [data-approval-stack][data-session-id="<chat>"] [data-slot="tool-approval-card"][data-request-id="<id>"] { display: none !important }
// plus a small observer that hides the empty frame the app's card stack leaves behind (marked `data-estmere-replaced`, so one `[data-estmere-replaced]` rule
// does it). Both come from attributes the Desktop puts on its own approval card (`data-slot`, `data-request-id`, and on its stack `data-approval-stack`, `data-session-id`). A rule for a request
// that is not on screen matches nothing. A drawn card's claim goes when it unmounts; a QuickBooks write stays hidden by the store's fail safe until it is
// answered here or leaves the pending list. It never clicks, answers or removes the native card: only `display`, and `inert` on the hidden card so the
// Desktop's Enter/Escape approval keys cannot press it either (an inert this hider set is removed again when the card is released).
//
// If a Desktop update renames those attributes, the rules stop matching and the native card simply stays visible beside the Estmere card or fail-safe panel
// until this file is updated (it fails open: a native limitation, not fixable from a plugin). The same holds after the plugin is unloaded. It cannot hide
// more than the requests it was given, and it never hides a non-QuickBooks approval.
import { isRequestId, isSessionId } from './store.js'

const CARD = '[data-slot="tool-approval-card"]'
const STACK = '[data-approval-stack]'

/** The rule for ONE request of ONE chat: the app's stack names its chat (`data-session-id`), so the same request id in another chat is not touched. */
export const hideRule = (sessionId, requestId) => `${STACK}[data-session-id="${sessionId}"] ${CARD}[data-request-id="${requestId}"]`

/** @param {{store: any, document?: Document, MutationObserverImpl?: any}} deps */
export function installNativeHider({ store, marker = 'data-estmere-replaced', document: doc = typeof document === 'undefined' ? null : document, MutationObserverImpl = typeof MutationObserver === 'undefined' ? null : MutationObserver }) {
  if (!doc) {
    return () => {}
  }

  const style = doc.createElement('style')

  style.setAttribute('data-estmere-hide-native', '')
  doc.head.appendChild(style)

  const owned = `${marker}-inert` // cards this hider made inert (so a release never clears an inert the app set itself, or another hider's)

  const frames = () => {
    // The stack frame around a taken-over card: hidden only when every card in that frame is taken over.
    const taken = new Set(store.claimed().map(c => `${c.sessionId}\u0000${c.requestId}`))

    for (const stack of doc.querySelectorAll(STACK)) {
      const sid = stack.getAttribute('data-session-id') || ''
      const cards = [...stack.querySelectorAll(CARD)]
      const allTaken = cards.length > 0 && cards.every(card => taken.has(`${sid}\u0000${card.getAttribute('data-request-id') || ''}`))

      stack.toggleAttribute(marker, allTaken)

      // Review of 01bc115 (P1): `display: none` does not stop the Desktop's global Enter key (lib/keybinds/approval-keys.ts clicks the first
      // `[data-approval-run]` of the active stack that is not inside `[inert]`). A hidden native card is also made inert, so no key can approve it.
      for (const card of cards) {
        const mine = card.hasAttribute(owned)

        if (taken.has(`${sid}\u0000${card.getAttribute('data-request-id') || ''}`)) {
          if (!card.hasAttribute('inert')) {
            card.setAttribute('inert', '')
            card.setAttribute(owned, '')
          }
        } else if (mine) {
          card.removeAttribute('inert')
          card.removeAttribute(owned)
        }
      }
    }
  }

  const apply = () => {
    const taken = store.claimed().filter(c => isSessionId(c.sessionId) && isRequestId(c.requestId))

    style.textContent = [...taken.map(c => `${hideRule(c.sessionId, c.requestId)} { display: none !important; }`), `${STACK}[${marker}] { display: none !important; }`].join('\n')
    frames()
  }

  const stop = store.subscribe(apply)
  const observer = MutationObserverImpl ? new MutationObserverImpl(frames) : null

  // childList: a re-render that replaces a card; attributes `inert`: React reusing a card it had made inert while it left the stack clears `inert` when the
  // same request comes back (round-2 review: Enter then reached the hidden Run). Re-applying is idempotent, so its own mutation settles at once.
  observer?.observe(doc.body, { attributeFilter: ['inert'], attributes: true, childList: true, subtree: true })
  apply()

  return () => {
    stop()
    observer?.disconnect()
    style.remove()

    for (const stack of doc.querySelectorAll(STACK)) stack.removeAttribute(marker)
    for (const card of doc.querySelectorAll(`[${owned}]`)) {
      card.removeAttribute('inert')
      card.removeAttribute(owned)
    }
  }
}
