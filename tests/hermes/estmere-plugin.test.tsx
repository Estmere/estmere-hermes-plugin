// Runs inside a Hermes Desktop checkout (v0.23.4, the version members run): `sh scripts/test-in-hermes.sh <hermes checkout>` copies this file and the built
// plugin there and runs vitest. The plugin is loaded through the app's REAL runtime loader (import allowlist, SDK shim, error boundary); the card is drawn by
// the app's REAL `composer.top` slot, beside the app's REAL native approval stack (`PendingApprovalStack`); answers go through the app's real `$gateway` store and
// its real `host.requestProfile` route (only the sockets behind the gateways are fakes). Two connections: an ACTIVE gateway and a second route.
import { AssistantRuntimeProvider, type ThreadMessage, useExternalStoreRuntime } from '@assistant-ui/react'
import { act, cleanup, fireEvent, render as renderUi, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { ComposerTopSlot } from '@/app/chat/composer/composer-top-slot'
import { PendingApprovalStack } from '@/components/assistant-ui/tool/approval'
import { TranscriptDirectiveLeaf } from '@/components/assistant-ui/transcript-directive'
import type { HermesGateway } from '@/hermes'
import { $gateway } from '@/store/gateway'
import { answerApproval, clearAllPrompts, setApprovalRequest } from '@/store/prompts'
import { $activeSessionId, $gatewayState } from '@/store/session'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { emitGatewayEvent } from './events'
import { loadRuntimePlugin, unloadRuntimePlugin } from './runtime-loader'
import { routeBlobImportsToDataUrls } from './runtime-loader.test-helpers'

const routed = vi.hoisted(() => ({ byConnection: {} as Record<string, (method: string, params: Record<string, unknown>) => Promise<unknown>> }))

vi.mock('@/store/gateway', async importOriginal => {
  const original = await importOriginal<typeof import('@/store/gateway')>()

  return {
    ...original,
    requestGatewayForAgent: vi.fn(async (connectionId: string, _profile: string, method: string, params: Record<string, unknown>) => routed.byConnection[connectionId](method, params))
  }
})

const base = process.env.ESTMERE_PLUGIN_REPO

if (!base) {
  throw new Error('set ESTMERE_PLUGIN_REPO to the estmere-hermes-plugin checkout')
}

const source = readFileSync(join(base, 'plugin.js'), 'utf8')
const fixture = (name: string) => JSON.parse(readFileSync(join(base, 'tests/fixtures', `${name}.json`), 'utf8')) as Record<string, unknown> & { change_set: string; fingerprint: string; preview_id: string }
// `id`: the preview the write call names in its Arguments (a real call names the preview it writes; 0.1.21 holds the card to that name)
const native = (name: string, id?: string) => {
  const command = (JSON.parse(readFileSync(join(base, 'tests/fixtures/native', `${name}.native.json`), 'utf8')) as { command: string }).command

  return id ? command.replace(/^ {2}"preview_id": "[0-9a-f]{32}",$/m, `  "preview_id": "${id}",`) : command
}
// What the server's approval display filter does to the card text.
const filtered = (text: string) => text.replace(/ {20,}/g, run => `⟨+${run.length} whitespace chars⟩`)
const realPayload = (name: string) => JSON.parse(readFileSync(join(base, 'tests/fixtures/events', `${name}.tool-complete.json`), 'utf8')) as { result: { result: string } }

/** The tool.complete the member runtime REALLY sends (made by the real tui_gateway code), for a chat, with the preview id of the test. */
function previewEvent(sessionId: string, name: string, id?: string) {
  const payload = realPayload(name)

  if (id) {
    const inner = JSON.parse(payload.result.result) as { data: Record<string, unknown> }

    inner.data.preview_id = id
    payload.result = { result: JSON.stringify(inner) }
  }

  return { payload, session_id: sessionId, type: 'tool.complete' }
}

/** A fake gateway socket (one connection): holds chats by runtime id, refuses the rest the way the real one does. */
function connection(name: string, chats: Record<string, Array<{ command: string; request_id: string }>>, opts: { events?: Record<string, unknown[]>; failRespond?: boolean } = {}) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []

  const request = async (method: string, params: Record<string, unknown>) => {
    calls.push({ method, params })

    const rows = chats[String(params.session_id)]

    if (!rows) throw new Error(`session-scoped RPC rejected: method=${method} session_id='${params.session_id}' not in memory (${name})`)
    if (method === 'session.events.since') return { events: opts.events?.[String(params.session_id)] ?? [], latest_seq: 0, truncated: false }
    if (method === 'approval.pending') return { approvals: rows.map(r => ({ ...r })) }

    if (method === 'approval.respond') {
      if (opts.failRespond) throw new Error('socket closed')

      const at = rows.findIndex(r => r.request_id === params.request_id)

      if (at < 0) return { resolved: 0 }
      rows.splice(at, 1)

      return { resolved: 1 }
    }

    throw new Error(`unexpected ${method}`)
  }

  return { calls, request, responds: () => calls.filter(c => c.method === 'approval.respond').map(c => c.params) }
}

type Conn = ReturnType<typeof connection>

/** Make the app's active gateway `active` and `others` its other connections (reachable through host.requestProfile). */
function wireConnections(active: Conn, others: Record<string, Conn> = {}) {
  $gateway.set({ request: active.request } as unknown as HermesGateway)
  routed.byConnection = Object.fromEntries(Object.entries(others).map(([id, c]) => [id, c.request]))
  ;(window as unknown as { hermesDesktop: unknown }).hermesDesktop = {
    getProfileRoutes: async () => Object.keys(others).map(id => ({ connectionId: id, mode: 'remote', profile: 'default', targetProfile: 'default' }))
  }
}

function Runtime({ children }: { children: ReactNode }) {
  const runtime = useExternalStoreRuntime<ThreadMessage>({ isRunning: false, messages: [], onNew: async () => {} })

  return <AssistantRuntimeProvider runtime={runtime}>{children}</AssistantRuntimeProvider>
}

/** The chat's transcript bottom (the native approval stack) and the composer's top slot for the same chat. */
const chat = (sessionId: string) => (
  <Runtime>
    <PendingApprovalStack />
    <ComposerTopSlot sessionId={sessionId} />
  </Runtime>
)

const park = (sessionId: string, name: string, requestId: string) =>
  act(() => void setApprovalRequest({ choices: ['once', 'deny'], command: native(name), description: 'change the books in QuickBooks', requestId, serverRequestId: `srq-${requestId}`, sessionId }))

const nativeCard = (container: HTMLElement, requestId: string) => container.querySelector<HTMLElement>(`[data-slot="tool-approval-card"][data-request-id="${requestId}"]`)
const displayed = (el: Element | null) => (el ? getComputedStyle(el).display : 'absent')
const click = (container: HTMLElement, selector: string) => act(() => void fireEvent.click(container.querySelector(selector)!))
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const cardOf = (container: HTMLElement) => container.querySelector('[data-estmere-changeset]')

beforeAll(() => {
  stubMenuDomApis()
  stubResizeObserver()
})

beforeEach(async () => {
  vi.restoreAllMocks()
  $gatewayState.set('open' as never)
  routeBlobImportsToDataUrls()
  expect(await loadRuntimePlugin(source, 'estmere test')).toBe('estmere')
})

afterEach(() => {
  cleanup()
  unloadRuntimePlugin('estmere')
  clearAllPrompts()
  $gateway.set(null)
  $activeSessionId.set(null)
  delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop
  // what a plugin reload hands to the next incarnation (card-pages.js): one test's unload must not reach the next test's load
  delete (window as unknown as Record<string, unknown>).__estmereQboReloadGuard
  delete (window as unknown as Record<string, unknown>).__estmereQboCardPages
})

describe('estmere plugin: one card, drawn from the pending approval and the preview, with no directive from the assistant', () => {
  it('the card appears by itself, the native card for that request is hidden, and Approve answers it exactly as the native card would', async () => {
    const conn = connection('member', { s1: [{ command: filtered(native('je-edit')), request_id: 'req-1' }] })

    wireConnections(conn)
    $activeSessionId.set('s1')
    const { container } = renderUi(chat('s1'))

    emitGatewayEvent(previewEvent('s1', 'je-edit') as never)
    park('s1', 'je-edit', 'req-1')

    await waitFor(() => expect(cardOf(container)).not.toBeNull())
    expect(container.querySelector('[data-change-set-status="pending"]')?.textContent).toMatch(/Waiting for your decision/)
    expect(container.querySelector('[data-change-set-body]')?.textContent).toMatch(/Edit journal/)
    // ONE card: the native one is still in the DOM (so its own keys and fallbacks keep working) but is not displayed, and neither is its empty frame.
    expect(nativeCard(container, 'req-1')).not.toBeNull()
    await waitFor(() => expect(displayed(nativeCard(container, 'req-1'))).toBe('none'))
    expect(displayed(container.querySelector('[data-approval-stack]'))).toBe('none')
    // No Details toggle, no exact-text toggle.
    expect(container.querySelector('[data-change-set-details], [data-change-set-text], details')).toBeNull()

    click(container, '[data-action="approve"]')
    await waitFor(() => expect(container.querySelector('[data-change-set-status="approved"]')).not.toBeNull())
    expect(conn.responds()).toEqual([{ all: false, choice: 'once', request_id: 'req-1', session_id: 's1' }])

    // What the native card's own fallback sends for the same request.
    const nativeSide = connection('native', { s1: [] })

    await answerApproval({ request: nativeSide.request } as never, { requestId: 'req-1', serverRequestId: undefined, sessionId: 's1' } as never, 'once')
    expect(nativeSide.responds()[0]).toMatchObject(conn.responds()[0])
  })

  it('Reject sends deny', async () => {
    const conn = connection('member', { s1: [{ command: filtered(native('je-edit')), request_id: 'req-1' }] })

    wireConnections(conn)
    $activeSessionId.set('s1')
    const { container } = renderUi(chat('s1'))

    emitGatewayEvent(previewEvent('s1', 'je-edit') as never)
    park('s1', 'je-edit', 'req-1')
    await waitFor(() => expect(cardOf(container)).not.toBeNull())
    click(container, '[data-action="skip"]')
    await waitFor(() => expect(container.querySelector('[data-change-set-status="rejected"]')?.textContent).toMatch(/Rejected/))
    expect(conn.responds()).toEqual([{ all: false, choice: 'deny', request_id: 'req-1', session_id: 's1' }])
  })

  it('a preview made earlier is drawn too when the card is opened late (the composer mounts after the approval is pending)', async () => {
    const conn = connection('member', { s1: [{ command: filtered(native('je-edit')), request_id: 'req-1' }] })

    wireConnections(conn)
    $activeSessionId.set('s1')
    emitGatewayEvent(previewEvent('s1', 'je-edit') as never)
    park('s1', 'je-edit', 'req-1')

    const { container } = renderUi(chat('s1'))

    await waitFor(() => expect(cardOf(container)).not.toBeNull())
  })

  it('the assistant\'s directive is one line, never a second card, and a wrong fingerprint in it turns it red', async () => {
    const conn = connection('member', { s1: [{ command: filtered(native('je-edit')), request_id: 'req-1' }] })

    wireConnections(conn)
    $activeSessionId.set('s1')
    emitGatewayEvent(previewEvent('s1', 'je-edit') as never)

    const id = fixture('je-edit').preview_id
    const line = renderUi(<TranscriptDirectiveLeaf text={`::estmere-changeset{preview_id="${id}" fingerprint="0123456789ab"}`} />)

    await waitFor(() => expect(line.container.querySelector('[data-estmere-directive-line]')).not.toBeNull())
    expect(line.container.querySelector('[data-estmere-directive-line]')?.textContent).toMatch(/names fingerprint 0123456789ab/)
    expect(line.container.querySelector('[data-estmere-changeset], [data-action]')).toBeNull()
  })

  // Changed for the fail safe (Dec 28): the native card used to stay on screen with a one-line "declined" note. Now the drawing is never a card, the native
  // card (which shows only preview_id and fingerprint) stays hidden, and the fail-safe panel offers Reject only.
  it('a drawing that disagrees with the gateway\'s text is NOT the approval: the native card stays hidden and the fail-safe panel offers only Reject', async () => {
    const conn = connection('member', { s1: [{ command: filtered(native('je-edit')), request_id: 'req-1' }] })
    const ev = previewEvent('s1', 'je-edit')
    const inner = JSON.parse(ev.payload.result.result) as { data: { ledger_change_set: unknown } }
    // The gateway's text is untouched; only the drawing's data says something else (an account the text does not contain).
    const rewrite = (node: unknown): unknown =>
      typeof node === 'string' ? node.replace(/Shipping Expense/g, 'Zzyzx Holdings') : Array.isArray(node) ? node.map(rewrite) : node && typeof node === 'object' ? Object.fromEntries(Object.entries(node).map(([k, v]) => [k, rewrite(v)])) : node

    inner.data.ledger_change_set = rewrite(inner.data.ledger_change_set)
    ev.payload.result = { result: JSON.stringify(inner) }
    wireConnections(conn)
    $activeSessionId.set('s1')
    const { container } = renderUi(chat('s1'))

    emitGatewayEvent(ev as never)
    park('s1', 'je-edit', 'req-1')
    await waitFor(() => expect(container.querySelector('[data-estmere-fail-safe="blocked"]')).not.toBeNull())
    expect([...container.querySelectorAll('[data-estmere-composer-top] [data-action]')].map(el => el.getAttribute('data-action'))).toEqual(['fail-safe-reject'])
    expect(cardOf(container)).toBeNull()
    expect(displayed(nativeCard(container, 'req-1'))).toBe('none')
  })

  // Review of 01bc115 (P1): the Desktop's global Enter key (lib/keybinds/approval-keys.ts) clicks the first `[data-approval-run]` of the active stack that is
  // not inside `[inert]`; `display: none` alone does not stop it. A hidden QuickBooks write card is inert, so Enter approves nothing: with the fail-safe panel up,
  // and with a drawn Ledger card (whose Approve, and its delete/void confirmation, stay the only way to say yes).
  it('Enter cannot approve a hidden native card: not behind the fail-safe panel, not behind a drawn card', async () => {
    const { handleApprovalKey, releaseApprovalKey } = await import('@/lib/keybinds/approval-keys')
    const enter = () => act(() => {
      releaseApprovalKey()
      handleApprovalKey(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }))
    })
    const conn = connection('member', { s1: [{ command: filtered(native('je-edit')), request_id: 'req-1' }], s2: [{ command: filtered(native('je-edit')), request_id: 'req-2' }] })

    wireConnections(conn)
    $activeSessionId.set('s1')
    const blocked = renderUi(chat('s1'))

    park('s1', 'je-edit', 'req-1') // no preview in this chat: nothing can be drawn
    await waitFor(() => expect(blocked.container.querySelector('[data-estmere-fail-safe="blocked"]')).not.toBeNull(), { timeout: 20000 })
    enter()
    enter()
    await sleep(50)
    expect(conn.responds()).toEqual([])
    expect(nativeCard(blocked.container, 'req-1')?.hasAttribute('inert')).toBe(true)
    cleanup()

    $activeSessionId.set('s2')
    const drawn = renderUi(chat('s2'))

    emitGatewayEvent(previewEvent('s2', 'je-edit') as never)
    park('s2', 'je-edit', 'req-2')
    await waitFor(() => expect(cardOf(drawn.container)).not.toBeNull())
    await waitFor(() => expect(displayed(nativeCard(drawn.container, 'req-2'))).toBe('none'))
    enter()
    await sleep(50)
    expect(conn.responds()).toEqual([])
    expect(nativeCard(drawn.container, 'req-2')?.hasAttribute('inert')).toBe(true)
    expect(drawn.container.querySelector('[data-change-set-status="pending"]')).not.toBeNull()
    click(drawn.container, '[data-action="approve"]')
    await waitFor(() => expect(conn.responds()).toEqual([{ all: false, choice: 'once', request_id: 'req-2', session_id: 's2' }]))
  }, 30000)

  // Round-2 review of e927479 (P1): the same request removed and parked again before its exit animation ends makes React reuse the card element and clear the
  // `inert` it had set; the hider must put it back, or Enter reaches the hidden Run (and Escape the hidden Reject).
  it('a request removed and parked again keeps its hidden native card inert', async () => {
    const { handleApprovalKey, releaseApprovalKey } = await import('@/lib/keybinds/approval-keys')
    const { clearApprovalRequest } = await import('@/store/prompts')
    const key = (k: string) => act(() => {
      releaseApprovalKey()
      handleApprovalKey(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: k }))
    })
    const conn = connection('member', { s1: [{ command: filtered(native('je-edit')), request_id: 'req-1' }] })

    wireConnections(conn)
    $activeSessionId.set('s1')
    const { container } = renderUi(chat('s1'))

    park('s1', 'je-edit', 'req-1')
    await waitFor(() => expect(container.querySelector('[data-estmere-fail-safe="blocked"]')).not.toBeNull(), { timeout: 20000 })
    act(() => void clearApprovalRequest('s1', 'req-1'))
    park('s1', 'je-edit', 'req-1')
    await sleep(100)
    key('Enter')
    key('Escape')
    await sleep(50)
    expect(conn.responds()).toEqual([])
    expect(nativeCard(container, 'req-1')?.hasAttribute('inert')).toBe(true)
  }, 30000)

  // Changed for the fail safe (Dec 28): a failed answer used to bring the native card back; now it stays hidden and the card's own buttons can try again.
  it('a failed answer shows the reason and keeps the native card hidden', async () => {
    const conn = connection('member', { s1: [{ command: filtered(native('je-edit')), request_id: 'req-1' }] }, { failRespond: true })

    wireConnections(conn)
    $activeSessionId.set('s1')
    const { container } = renderUi(chat('s1'))

    emitGatewayEvent(previewEvent('s1', 'je-edit') as never)
    park('s1', 'je-edit', 'req-1')
    await waitFor(() => expect(displayed(nativeCard(container, 'req-1'))).toBe('none'))
    click(container, '[data-action="approve"]')
    await waitFor(() => expect(container.querySelector('[data-change-set-status="failed"]')?.textContent).toMatch(/socket closed/))
    await sleep(100)
    expect(displayed(nativeCard(container, 'req-1'))).toBe('none')
  })

  it('without approval.pending on this build there is no card and the native card is the whole story', async () => {
    const request = vi.fn(async () => {
      throw new Error('unknown method approval.pending')
    })

    $gateway.set({ request } as unknown as HermesGateway)
    $activeSessionId.set('s1')
    const { container } = renderUi(chat('s1'))

    emitGatewayEvent(previewEvent('s1', 'je-edit') as never)
    park('s1', 'je-edit', 'req-1')
    await sleep(300)
    expect(cardOf(container)).toBeNull()
    expect(displayed(nativeCard(container, 'req-1'))).not.toBe('none')
  })

  it('an approval that is not the QuickBooks write is never hidden', async () => {
    const conn = connection('member', { s1: [{ command: filtered(native('je-edit')), request_id: 'req-1' }] })

    wireConnections(conn)
    $activeSessionId.set('s1')
    const { container } = renderUi(chat('s1'))

    emitGatewayEvent(previewEvent('s1', 'je-edit') as never)
    act(() => void setApprovalRequest({ choices: ['once', 'deny'], command: 'rm -rf /tmp/x', description: 'dangerous command', requestId: 'req-other', serverRequestId: 'srq-o', sessionId: 's1' }))
    await sleep(300)
    expect(displayed(nativeCard(container, 'req-other'))).not.toBe('none')
  })

  it('hides the native card of THIS chat only: the same request id in another chat\'s stack is left alone', async () => {
    const conn = connection('member', { s1: [{ command: filtered(native('je-edit')), request_id: 'req-1' }] })

    wireConnections(conn)
    $activeSessionId.set('s1')
    const { container } = renderUi(chat('s1'))

    emitGatewayEvent(previewEvent('s1', 'je-edit') as never)
    park('s1', 'je-edit', 'req-1')
    await waitFor(() => expect(displayed(nativeCard(container, 'req-1'))).toBe('none'))

    const other = document.createElement('div')

    other.innerHTML = '<section data-approval-stack="" data-session-id="another-chat"><article data-slot="tool-approval-card" data-request-id="req-1">other</article></section>'
    document.body.appendChild(other)
    await sleep(100)
    expect(displayed(other.querySelector('article'))).not.toBe('none')
    expect(displayed(other.querySelector('section'))).not.toBe('none')
    other.remove()
  })

  it('unloading the plugin brings the native card back and leaves no style behind', async () => {
    const conn = connection('member', { s1: [{ command: filtered(native('je-edit')), request_id: 'req-1' }] })

    wireConnections(conn)
    $activeSessionId.set('s1')
    const { container } = renderUi(chat('s1'))

    emitGatewayEvent(previewEvent('s1', 'je-edit') as never)
    park('s1', 'je-edit', 'req-1')
    await waitFor(() => expect(displayed(nativeCard(container, 'req-1'))).toBe('none'))
    unloadRuntimePlugin('estmere')
    await waitFor(() => expect(displayed(nativeCard(container, 'req-1'))).not.toBe('none'))
    expect(document.querySelector('style[data-estmere-hide-native]')).toBeNull()
  })
})

describe('estmere plugin: two connections open in the same app', () => {
  it('a chat on the SECOND connection while the other Hermes is the active gateway: the card finds its own connection, answers there, and the active one never hears about it', async () => {
    const personal = connection('personal-hermes', { 'p-chat': [] }) // the active gateway: the other Hermes, with its own chat focused
    const member = connection('member-runtime', { 'm-chat': [{ command: filtered(native('je-edit')), request_id: 'req-m' }] })

    wireConnections(personal, { 'conn-member': member })
    $activeSessionId.set('m-chat')
    const { container } = renderUi(chat('m-chat'))

    emitGatewayEvent(previewEvent('m-chat', 'je-edit') as never)
    park('m-chat', 'je-edit', 'req-m')
    await waitFor(() => expect(cardOf(container)).not.toBeNull(), { timeout: 4000 })
    await waitFor(() => expect(displayed(nativeCard(container, 'req-m'))).toBe('none'))

    click(container, '[data-action="approve"]')
    await waitFor(() => expect(container.querySelector('[data-change-set-status="approved"]')).not.toBeNull())
    expect(member.responds()).toEqual([{ all: false, choice: 'once', request_id: 'req-m', session_id: 'm-chat' }])
    expect(personal.responds()).toEqual([])
    expect(personal.calls.every(c => c.params.session_id === 'm-chat')).toBe(true)
    expect(personal.calls.some(c => c.params.session_id === 'p-chat')).toBe(false)
  })

  it('two chats with the same approval pending, one per connection, each card answers its OWN connection', async () => {
    const personal = connection('personal-hermes', { 'p-chat': [{ command: filtered(native('je-edit', 'a'.repeat(32))), request_id: 'req-p' }] })
    const member = connection('member-runtime', { 'm-chat': [{ command: filtered(native('je-edit', 'b'.repeat(32))), request_id: 'req-m' }] })

    wireConnections(personal, { 'conn-member': member })
    const left = renderUi(chat('p-chat'))
    const right = renderUi(chat('m-chat'))

    emitGatewayEvent(previewEvent('p-chat', 'je-edit', 'a'.repeat(32)) as never)
    emitGatewayEvent(previewEvent('m-chat', 'je-edit', 'b'.repeat(32)) as never)
    // The same text is pending in both chats: each card is tied to the preview of ITS chat only.
    await waitFor(() => expect(cardOf(left.container)).not.toBeNull(), { timeout: 4000 })
    await waitFor(() => expect(cardOf(right.container)).not.toBeNull(), { timeout: 4000 })

    click(right.container, '[data-action="approve"]')
    await waitFor(() => expect(right.container.querySelector('[data-change-set-status="approved"]')).not.toBeNull())
    click(left.container, '[data-action="skip"]')
    await waitFor(() => expect(left.container.querySelector('[data-change-set-status="rejected"]')).not.toBeNull())

    expect(member.responds()).toEqual([{ all: false, choice: 'once', request_id: 'req-m', session_id: 'm-chat' }])
    expect(personal.responds()).toEqual([{ all: false, choice: 'deny', request_id: 'req-p', session_id: 'p-chat' }])
  })
})

// The signed updater can install a new plugin.js while a QuickBooks card is being paged; Desktop disposes the old incarnation and loads the new one
// (same-id reload), and without the hand-over the card vanishes and the place is lost. The approval stayed pending on the server. Here the update is the app's own
// unloadRuntimePlugin + loadRuntimePlugin, with the approval pending in a mounted chat whose replay (session.events.since) holds the preview.
describe('estmere plugin: a hot reload (plugin update) while a QuickBooks card is open', () => {
  const PREVIEW_TOOL = 'mcp__estie__estmere_qbo_api_preview'
  const replayOf = (event: { payload: unknown }) => [{ payload: event.payload, seq: 1, type: 'tool.complete' }]
  const enterKey = async () => {
    const { handleApprovalKey, releaseApprovalKey } = await import('@/lib/keybinds/approval-keys')

    act(() => {
      releaseApprovalKey()
      handleApprovalKey(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }))
    })
  }
  const update = async () => {
    unloadRuntimePlugin('estmere')
    expect(await loadRuntimePlugin(source, 'estmere update')).toBe('estmere')
  }
  /** Approve, plus the delete/void "are you sure" click when the card asks it. */
  const approve = async (container: HTMLElement) => {
    click(container, '[data-action="approve"]')
    await sleep(20)
    if (container.querySelector('[data-action="approve-all-confirm"]')) click(container, '[data-action="approve-all-confirm"]')
  }

  it('a set paged to change 3 comes back by itself on change 3, still waiting; the native card stays hidden and inert; nothing is answered until Approve', async () => {
    const live = previewEvent('s1', 'set-mixed')
    const conn = connection('member', { s1: [{ command: filtered(native('set-mixed')), request_id: 'req-1' }] }, { events: { s1: replayOf(live) } })

    wireConnections(conn)
    $activeSessionId.set('s1')
    const { container } = renderUi(chat('s1'))

    emitGatewayEvent(live as never)
    park('s1', 'set-mixed', 'req-1')
    await waitFor(() => expect(container.querySelector('[data-carousel-position]')?.textContent).toBe('1 of 4'))
    click(container, '[data-carousel-next]')
    click(container, '[data-carousel-next]')
    expect(container.querySelector('[data-carousel-position]')?.textContent).toBe('3 of 4')
    // the delete/void "are you sure" step was opened before the update: it must NOT survive it
    click(container, '[data-action="approve"]')
    expect(container.querySelector('[data-action="approve-all-confirm"]')).not.toBeNull()

    await update()
    // the new incarnation is up: the native card is hidden and inert from its first render, before any RPC of the new store has answered
    expect(displayed(nativeCard(container, 'req-1'))).toBe('none')
    expect(nativeCard(container, 'req-1')?.hasAttribute('inert')).toBe(true)

    // by itself: no chat switch, no new event, no agent turn
    await waitFor(() => expect(container.querySelector('[data-carousel-position]')?.textContent).toBe('3 of 4'), { timeout: 8000 })
    expect(container.querySelector('[data-change-set-status="pending"]')?.textContent).toMatch(/Waiting for your decision/)
    expect(container.querySelector('[data-action="approve-all-confirm"]')).toBeNull()
    expect(container.querySelector('[data-action="approve"]')).not.toBeNull()
    expect(conn.responds()).toEqual([])
    expect(displayed(nativeCard(container, 'req-1'))).toBe('none')
    expect(nativeCard(container, 'req-1')?.hasAttribute('inert')).toBe(true)

    await enterKey()
    await sleep(50)
    expect(conn.responds()).toEqual([])

    // one Approve asks again (delete/void), and only the confirmation answers: exactly once
    click(container, '[data-action="approve"]')
    await sleep(20)
    expect(conn.responds()).toEqual([])
    click(container, '[data-action="approve-all-confirm"]')
    await waitFor(() => expect(container.querySelector('[data-change-set-status="approved"]')).not.toBeNull())
    expect(conn.responds()).toEqual([{ all: false, choice: 'once', request_id: 'req-1', session_id: 's1' }])
  }, 30000)

  // review of 9c7bb41 (P2): the agent asks again for the SAME preview (a new request id) while the card is on change 3 with the delete/void step open;
  // the card must start over for the new request (change 1, no confirmation), not keep the old request's place or click.
  it('a new request for the same preview starts on change 1 with no confirmation carried over', async () => {
    const live = previewEvent('s1', 'set-mixed')
    const rows = [{ command: filtered(native('set-mixed')), request_id: 'req-1' }]
    const conn = connection('member', { s1: rows }, { events: { s1: replayOf(live) } })

    wireConnections(conn)
    $activeSessionId.set('s1')
    const { container } = renderUi(chat('s1'))

    emitGatewayEvent(live as never)
    park('s1', 'set-mixed', 'req-1')
    await waitFor(() => expect(container.querySelector('[data-carousel-position]')?.textContent).toBe('1 of 4'))
    click(container, '[data-carousel-next]')
    click(container, '[data-carousel-next]')
    click(container, '[data-action="approve"]')
    expect(container.querySelector('[data-action="approve-all-confirm"]')).not.toBeNull()

    rows.splice(0, 1, { command: filtered(native('set-mixed')), request_id: 'req-2' })
    act(() => {
      clearAllPrompts()
    })
    park('s1', 'set-mixed', 'req-2')
    await waitFor(() => expect(container.querySelector('[data-estmere-request="req-2"] [data-carousel-position]')?.textContent).toBe('1 of 4'), { timeout: 8000 })
    expect(container.querySelector('[data-action="approve-all-confirm"]')).toBeNull()
    expect(conn.responds()).toEqual([])
  }, 30000)

  it('a bundle paged to set 3 reopens on set 3; a stored page for another request is ignored', async () => {
    const fx = fixture('rows-bundles/bundle-10')
    const live = { payload: { args: {}, name: PREVIEW_TOOL, result: { result: JSON.stringify(fx) }, tool_id: 'call-bundle' }, session_id: 's1', type: 'tool.complete' }
    const rows = [{ command: filtered(native('bundle-10-preview-id-first')), request_id: 'req-b' }]
    const conn = connection('member', { s1: rows }, { events: { s1: replayOf(live) } })

    wireConnections(conn)
    $activeSessionId.set('s1')
    const { container } = renderUi(chat('s1'))

    emitGatewayEvent(live as never)
    park('s1', 'bundle-10-preview-id-first', 'req-b')
    await waitFor(() => expect(container.querySelector('[data-bundle-position]')?.getAttribute('data-bundle-position')).toBe('1'))
    click(container, '[data-bundle-next]')
    click(container, '[data-bundle-next]')
    expect(container.querySelector('[data-bundle-position]')?.getAttribute('data-bundle-position')).toBe('3')

    await update()
    expect(displayed(nativeCard(container, 'req-b'))).toBe('none')
    expect(nativeCard(container, 'req-b')?.hasAttribute('inert')).toBe(true)
    await waitFor(() => expect(container.querySelector('[data-bundle-position]')?.getAttribute('data-bundle-position')).toBe('3'), { timeout: 8000 })
    expect(conn.responds()).toEqual([])
    await enterKey()
    await sleep(50)
    expect(conn.responds()).toEqual([])

    // Another update during which the agent asked again (a new request for the same bundle): the place stored for req-b is not used for req-c.
    unloadRuntimePlugin('estmere')
    act(() => {
      clearAllPrompts()
    })
    rows.splice(0, 1, { command: filtered(native('bundle-10-preview-id-first')), request_id: 'req-c' })
    park('s1', 'bundle-10-preview-id-first', 'req-c')
    expect(await loadRuntimePlugin(source, 'estmere update 2')).toBe('estmere')
    await waitFor(() => expect(container.querySelector('[data-estmere-request="req-c"] [data-bundle-position]')?.getAttribute('data-bundle-position')).toBe('1'), { timeout: 8000 })

    await approve(container)
    await waitFor(() => expect(conn.responds()).toEqual([{ all: false, choice: 'once', request_id: 'req-c', session_id: 's1' }]))
  }, 30000)
})
