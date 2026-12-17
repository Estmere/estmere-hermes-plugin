// RIG for hide-this-device: the REAL Hermes Desktop v0.23.4 renderer pieces a member sees with two machines registered (This device + the Estmere server):
// the sidebar profile/machine rail (ProfileRail), the statusbar machine picker (ConnectionSwitcher, menu opened by the driver) and the app's notification
// stack, with the plugin loaded through the app's real runtime loader. Only Electron is replaced: a small `window.hermesDesktop` bridge lists the two
// connections and the agent roster. No gateway is dialed.
//   /harness/machines.html?plugin=new|none&active=<connection id>
// scripts/shoot-machines.mjs drives it.
import '../src/styles.css'

import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router'

import { ConnectionSwitcher } from '../src/app/chat/sidebar/connection-switcher'
import { ProfileRail } from '../src/app/chat/sidebar/profile-switcher'
import { NotificationStack } from '../src/components/notifications'
import { RootTooltipProvider } from '../src/components/ui/tooltip'
import { loadRuntimePlugin } from '../src/contrib/runtime-loader'
import { ProfileI18nProvider as I18nProvider } from '../src/i18n/profile-provider'
import { $connectionsRegistry } from '../src/store/connection-registry-state'
import { $profiles } from '../src/store/profile'
import { $connection } from '../src/store/session'
import { ThemeProvider } from '../src/themes/context'

import newPlugin from './plugin.js?raw'

const q = new URLSearchParams(location.search)
const which = q.get('plugin') === 'none' ? 'none' : 'new'
const active = q.get('active') ?? 'estmere-ws'
const SERVER = { id: 'estmere-ws', kind: 'remote', label: 'member-ai.example.com', url: 'https://member-ai.example.com' }
const LOCAL = { id: 'local', kind: 'local', label: 'This device' }
const registry = { connections: [LOCAL, SERVER], primary: SERVER.id }
const roster = {
  agents: [
    { connectionId: 'local', handle: 'default-local', profile: 'default' },
    { connectionId: SERVER.id, handle: 'default', profile: 'default' }
  ],
  sources: [
    { connectionId: 'local', reachable: true },
    { connectionId: SERVER.id, reachable: true }
  ]
}

;(window as unknown as { hermesDesktop: unknown }).hermesDesktop = {
  connections: { list: async () => registry },
  getAgentRoster: async () => roster
}

$connectionsRegistry.set(registry as never)
$profiles.set([{ is_default: true, name: 'default' }] as never)
$connection.set({ baseUrl: 'http://127.0.0.1', connectionId: active, mode: active === 'local' ? 'local' : 'remote', profile: 'default' } as never)
;(window as unknown as { __switchTo: (id: string) => void }).__switchTo = id =>
  $connection.set({ baseUrl: 'http://127.0.0.1', connectionId: id, mode: id === 'local' ? 'local' : 'remote', profile: 'default' } as never)

function App() {
  const [ready, setReady] = useState(which === 'none')

  useEffect(() => {
    if (which === 'none') return
    void loadRuntimePlugin(newPlugin, 'machines harness').then(() => setReady(true))
  }, [])

  return (
    <div data-harness-ready={ready ? '' : undefined} style={{ display: 'flex', flexDirection: 'column', gap: 16, padding: 16, paddingTop: 200, width: 420 }}>
      <div style={{ fontSize: 12, opacity: 0.6 }}>plugin: {which}, active machine: {active}</div>
      <div data-harness="rail" style={{ border: '1px solid var(--ui-stroke-tertiary)', borderRadius: 6, padding: 6 }}>
        <ProfileRail />
      </div>
      <div data-harness="switcher" style={{ border: '1px solid var(--ui-stroke-tertiary)', borderRadius: 6, height: 28, padding: 2 }}>
        <ConnectionSwitcher onConnect={() => undefined} />
      </div>
      <NotificationStack />
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider>
      <ThemeProvider>
        <RootTooltipProvider>
          <MemoryRouter>
            <App />
          </MemoryRouter>
        </RootTooltipProvider>
      </ThemeProvider>
    </I18nProvider>
  </StrictMode>
)
