// RIG for the QuickBooks card: one change-set fixture drawn by the card's own ChangeSetView (src/features/qbo-change-sets/ui.js) inside the REAL Hermes
// Desktop v0.23.4 styles and theme, so a layout change can be seen before and after without a gateway. scripts/shoot-card.sh copies the two ui.js
// versions (before = a git ref, after = the worktree) and the fixture next to this file.
//   /harness/card.html?ui=before|after
import '../src/styles.css'

import { createElement, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { ThemeProvider } from '../src/themes/context'

import fx from './card-fixture.json'
import * as after from './qbo-after/ui.js'
import * as afterModel from './qbo-after/model.js'
import * as before from './qbo-before/ui.js'
import * as beforeModel from './qbo-before/model.js'

const which = new URLSearchParams(location.search).get('ui') === 'before' ? 'before' : 'after'
const ui = which === 'before' ? before : after
const model = which === 'before' ? beforeModel : afterModel
// the wire as previewFromEvent builds it from the tool result (the result's own items and a bundle's sets ride along since 0.1.21)
const set = model.parseChangeSetCard({ fingerprint: fx.fingerprint, ledger: fx.ledger_change_set, schema: fx.ledger_change_set.schema, text: fx.change_set, resultItems: fx.items, sets: fx.sets })
const drawn = set && ui.assess(set).ok
const store = { subscribe: () => () => {}, snapshot: () => 0, statusOf: () => ({ kind: 'pending' }), cardsFor: () => [{ previewId: fx.preview_id, requestId: 'r1' }], routeOf: () => 'c', claim: () => () => {}, decide: async () => true }

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider>
      <div data-harness-ready="" data-harness-ui={which} style={{ maxWidth: 720, padding: 16 }}>
        <div data-harness-card="">
          {drawn ? (
            createElement(ui.__view, { previewId: fx.preview_id, sessionId: 's1', set, store })
          ) : (
            <div data-change-set-body="" data-harness-native="" style={{ border: '1px dashed var(--ui-stroke-secondary)', borderRadius: 8, padding: 12 }}>
              <div style={{ fontWeight: 600 }}>Not drawn by this plugin version: the native approval card shows the whole text</div>
              <pre style={{ fontSize: 11, maxHeight: 420, overflow: 'auto' }}>{fx.change_set}</pre>
            </div>
          )}
        </div>
      </div>
    </ThemeProvider>
  </StrictMode>
)
