// Hides the native approval card for the exact requests a mounted Estmere card has taken over, and nothing else.
//
// How: one <style> element in the document head holds one rule per taken-over request,
//     [data-approval-stack][data-session-id="<chat>"] [data-slot="tool-approval-card"][data-request-id="<id>"] { display: none !important }
// plus a small observer that hides the empty frame the app's card stack leaves behind (marked `data-estmere-replaced`, so one `[data-estmere-replaced]` rule
// does it). Both come from attributes the Desktop puts on its own approval card (`data-slot`, `data-request-id`, and on its stack `data-approval-stack`, `data-session-id`). A rule for a request
// that is not on screen matches nothing; the moment the Estmere card releases the request (a failed answer, the card unmounted, the plugin unloaded) the rule
// goes and the native card is back. It never clicks, answers or removes the native card: only `display`.
//
// If a Desktop update renames those attributes, the rules stop matching and the native card simply stays visible beside the Estmere card (two cards that
// both work), until this file is updated. It cannot hide more than the requests it was given, and it never hides an approval it has no card for.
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

  const frames = () => {
    // The stack frame around a taken-over card: hidden only when every card in that frame is taken over.
    const taken = new Set(store.claimed().map(c => `${c.sessionId}\u0000${c.requestId}`))

    for (const stack of doc.querySelectorAll(STACK)) {
      const sid = stack.getAttribute('data-session-id') || ''
      const cards = [...stack.querySelectorAll(CARD)]
      const allTaken = cards.length > 0 && cards.every(card => taken.has(`${sid}\u0000${card.getAttribute('data-request-id') || ''}`))

      stack.toggleAttribute(marker, allTaken)
    }
  }

  const apply = () => {
    const taken = store.claimed().filter(c => isSessionId(c.sessionId) && isRequestId(c.requestId))

    style.textContent = [...taken.map(c => `${hideRule(c.sessionId, c.requestId)} { display: none !important; }`), `${STACK}[${marker}] { display: none !important; }`].join('\n')
    frames()
  }

  const stop = store.subscribe(apply)
  const observer = MutationObserverImpl ? new MutationObserverImpl(frames) : null

  observer?.observe(doc.body, { childList: true, subtree: true })
  apply()

  return () => {
    stop()
    observer?.disconnect()
    style.remove()

    for (const stack of doc.querySelectorAll(STACK)) stack.removeAttribute(marker)
  }
}
