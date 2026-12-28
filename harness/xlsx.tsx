// LIVE harness for xlsx-preview: the REAL Hermes Desktop renderer pieces (Thread; the reply text goes through `renderMediaTags`, what the app's message store does to a streamed reply, so Thread draws a `MEDIA:` workbook as the
// app's own file card; the composer.top slot; the plugin runtime loader) for TWO chats that exist on a REAL Hermes gateway (v1.1.1, throwaway HERMES_HOME).
// Only Electron is replaced: `window.hermesDesktop.api` / `saveGatewayFile` call bindings the driver exposes, which do in Node what Electron's main process does
// (an authenticated HTTP request to that gateway's own `/api/fs/read-data-url` / `/api/fs/download`).
//   /harness/xlsx.html?a=<chat A id>&b=<chat B id>&dir=<folder holding the workbooks on the gateway's machine>
// scripts/shoot-xlsx.mjs drives it.
import '../src/styles.css'

import { AssistantRuntimeProvider, type ThreadMessage, useExternalStoreRuntime } from '@assistant-ui/react'
import { atom } from 'nanostores'
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'

import { ComposerTopSlot } from '../src/app/chat/composer/composer-top-slot'
import { PRIMARY_SESSION_VIEW, SessionViewProvider } from '../src/app/chat/session-view'
import { Thread } from '../src/components/assistant-ui/thread'
import { RootTooltipProvider } from '../src/components/ui/tooltip'
import { loadRuntimePlugin } from '../src/contrib/runtime-loader'
import { renderMediaTags } from '../src/lib/chat-messages/parts'
import { ProfileI18nProvider as I18nProvider } from '../src/i18n/profile-provider'
import { $activeSessionId, $gatewayState, $selectedStoredSessionId, setSessionOwnerHint } from '../src/store/session'
import { ThemeProvider } from '../src/themes/context'

import plugin from './plugin.js?raw'

const q = new URLSearchParams(location.search)
const A = q.get('a') ?? ''
const B = q.get('b') ?? ''
const dir = q.get('dir') ?? ''
const at = new Date('2026-12-27T17:00:00.000Z')
const meta = { custom: {}, steps: [], unstable_annotations: [], unstable_data: [], unstable_state: null }
const w = window as unknown as Record<string, any>

w.hermesDesktop = {
  ...(w.hermesDesktop ?? {}),
  api: (req: unknown) => w.__bridgeApi(req),
  saveGatewayFile: (req: unknown) => w.__bridgeSave(req)
}
// the owner the app's session list gives these chats: the gateway's own profile on this connection
for (const id of [A, B]) if (id) setSessionOwnerHint(id, { connectionId: 'gw-live', profile: 'default' })

w.__focus = (id: string) => {
  $activeSessionId.set(id)
  $selectedStoredSessionId.set(id)
}

const msgs = (user: string, reply: string): ThreadMessage[] => [
  { attachments: [], content: [{ text: user, type: 'text' }], createdAt: at, id: 'u1', metadata: { custom: {} }, role: 'user' } as unknown as ThreadMessage,
  { content: [{ text: renderMediaTags(reply), type: 'text' }], createdAt: at, id: 'a1', metadata: meta, role: 'assistant', status: { reason: 'stop', type: 'complete' } } as unknown as ThreadMessage
]

function Pane({ id, label, messages, pane }: { id: string; label: string; messages: ThreadMessage[]; pane: string }) {
  const runtime = useExternalStoreRuntime<ThreadMessage>({ isRunning: false, messages, onNew: async () => {} })
  const view = { ...PRIMARY_SESSION_VIEW, $runtimeId: atom<null | string>(id), $storedId: atom<null | string>(id) }

  return (
    <section data-chat-surface="" data-pane={pane} style={{ border: '1px solid var(--ui-stroke-secondary)', borderRadius: 8, display: 'flex', flex: 1, flexDirection: 'column', minWidth: 0, padding: 8 }}>
      <div style={{ color: 'var(--ui-text-tertiary)', fontSize: 11, paddingBottom: 6 }}>{label} · chat {id.slice(0, 18)}…</div>
      <SessionViewProvider value={view}>
        <AssistantRuntimeProvider runtime={runtime}>
          <div style={{ flex: 1, minHeight: 120 }}><Thread sessionId={id} /></div>
          <ComposerTopSlot sessionId={id} />
          <div style={{ border: '1px solid var(--ui-stroke-secondary)', borderRadius: 8, color: 'var(--ui-text-tertiary)', fontSize: 12, padding: '10px 12px' }}>Message box</div>
        </AssistantRuntimeProvider>
      </SessionViewProvider>
    </section>
  )
}

function Page() {
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    void (async () => {
      try {
        $gatewayState.set('open' as never)
        w.__focus(A)
        await loadRuntimePlugin(plugin, 'xlsx harness')
        setReady(true)
      } catch (e) {
        setError(String((e as Error)?.stack ?? e))
      }
    })()
  }, [])

  const a = msgs('Build the forecast and pull the November close workbook.', `Here they are.\n\nMEDIA:${dir}/generated-forecast.xlsx\n\nMEDIA:${dir}/fetched-close.xlsm\n\nThe second download looked short:\n\nMEDIA:${dir}/fetched-damaged.xlsx`)
  const b = msgs('Send me the close workbook too.', `Here it is.\n\nMEDIA:${dir}/fetched-close.xlsm`)

  return (
    <div data-harness-ready={ready ? 'yes' : error ? 'error' : 'no'} style={{ margin: '0 auto', maxWidth: 1500, padding: 12 }}>
      {error ? <pre data-harness-error="">{error}</pre> : null}
      {ready ? (
        <div style={{ display: 'flex', gap: 12 }}>
          <Pane id={A} label="Chat A" messages={a} pane="a" />
          <Pane id={B} label="Chat B" messages={b} pane="b" />
        </div>
      ) : null}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider>
      <ThemeProvider>
        <RootTooltipProvider>
          <Page />
        </RootTooltipProvider>
      </ThemeProvider>
    </I18nProvider>
  </StrictMode>
)
