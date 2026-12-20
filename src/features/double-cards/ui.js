// The Double approval card, drawn above the composer of the chat that is asking: the call in words, before -> after with names, the exact call (ids) in a
// collapsed section, and Approve / Reject that answer the NATIVE approval through the store. Plain createElement and the app's theme variables.
import { createElement as h, useEffect, useState, useSyncExternalStore } from 'react'

import { describeDoubleCall } from './model.js'

const dblMuted = { color: 'var(--ui-text-tertiary)' }
const dblMono = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

function useDblDark() {
  const read = () => typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
  const [dark, setDark] = useState(read)

  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return undefined

    const watch = new MutationObserver(() => setDark(read()))

    watch.observe(document.documentElement, { attributeFilter: ['class'], attributes: true })

    return () => watch.disconnect()
  }, [])

  return dark
}

const dblPalette = dark => ({
  accent: dark ? '#93c5fd' : '#1d4ed8',
  green: dark ? '#34d399' : '#047857',
  red: dark ? '#fca5a5' : '#b91c1c',
  amber: dark ? '#fcd34d' : '#92400e'
})

const dblButton = (c, kind, props, label) =>
  h(
    'button',
    {
      ...props,
      style: {
        borderRadius: 4,
        cursor: props.disabled ? 'default' : 'pointer',
        font: 'inherit',
        fontSize: '0.75rem',
        fontWeight: 500,
        lineHeight: 1.2,
        opacity: props.disabled ? 0.5 : 1,
        padding: '6px 12px',
        ...(kind === 'primary'
          ? { background: 'var(--primary, #18181b)', border: '1px solid transparent', color: 'var(--primary-foreground, #fafafa)' }
          : kind === 'danger'
            ? { background: '#dc2626', border: '1px solid transparent', color: '#fff' }
            : { background: 'transparent', border: '1px solid var(--ui-stroke-secondary)', color: 'var(--ui-text-primary)' })
      },
      type: 'button'
    },
    label
  )

function dblStatusLine(status, c) {
  switch (status.kind) {
    case 'pending':
      return { colour: c.accent, text: 'Waiting for your decision.' }
    case 'sending':
      return { text: 'Sending your answer…' }
    case 'approved':
      return { colour: c.green, text: 'Approved ✓' }
    case 'rejected':
      return { text: 'Rejected. Nothing was changed in Double.' }
    case 'failed':
      return { colour: c.red, text: `Could not send your answer: ${status.error || 'unknown error'}. The approval card is back: answer there.` }
    default:
      return null
  }
}

const dblCell = { borderBottom: '1px solid var(--ui-stroke-tertiary)', padding: '4px 10px', verticalAlign: 'top' }
const dblHead = { ...dblCell, ...dblMuted, fontSize: '0.6875rem', fontWeight: 500, textAlign: 'left' }

function DoubleCardView({ item, sessionId, store }) {
  const c = dblPalette(useDblDark())

  useSyncExternalStore(store.subscribe, store.snapshot)

  const status = store.statusOf(item.requestId)
  const takesOver = status.kind !== 'failed' && Boolean(store.routeOf(sessionId))

  useEffect(() => (takesOver ? store.claim(sessionId, item.requestId) : undefined), [store, takesOver, item.requestId, sessionId])

  const card = describeDoubleCall(store.book, item.call.tool, item.call.args)
  const line = dblStatusLine(status, c)
  const editable = status.kind === 'pending' || status.kind === 'failed'
  const danger = card.tone === 'delete'
  const decide = choice => void store.decide(item.requestId, choice)

  return h(
    'section',
    {
      'data-estmere-double-card': card.tool,
      'data-estmere-request': item.requestId,
      style: {
        border: status.kind === 'pending' ? `2px solid ${c.accent}` : '1px solid var(--ui-stroke-secondary)',
        borderRadius: 8,
        display: 'flex',
        flexDirection: 'column',
        fontSize: '0.8125rem',
        lineHeight: 1.45,
        margin: '0 0 8px',
        maxHeight: 'min(62vh, 560px)',
        maxWidth: 760,
        overflow: 'hidden'
      }
    },
    h(
      'header',
      { style: { borderBottom: '1px solid var(--ui-stroke-secondary)', padding: '8px 10px' } },
      h('div', { 'data-double-sentence': '', style: { fontWeight: 600 } }, card.sentence),
      h('div', { style: { ...dblMuted, fontSize: '0.6875rem' } }, [card.client ? `Client: ${card.client}` : '', card.month ? `Month: ${card.month}` : '', card.tone === 'post' ? 'the client sees this' : '', 'Double · needs your yes'].filter(Boolean).join(' · '))
    ),
    h(
      'div',
      { style: { minHeight: 0, overflowY: 'auto', padding: '6px 0' } },
      card.changes.length
        ? h(
            'table',
            { 'data-double-changes': '', style: { borderCollapse: 'collapse', width: '100%' } },
            h('thead', null, h('tr', null, h('th', { style: dblHead }, 'Field'), h('th', { style: dblHead }, 'Now'), h('th', { style: dblHead }, 'After'))),
            h(
              'tbody',
              null,
              card.changes.map(ch =>
                h(
                  'tr',
                  { 'data-double-change': ch.key, key: ch.key },
                  h('td', { style: { ...dblCell, ...dblMuted, whiteSpace: 'nowrap' } }, ch.label),
                  h('td', { style: { ...dblCell, color: c.red } }, ch.before),
                  h('td', { style: { ...dblCell, color: c.green, fontWeight: 500 } }, ch.after)
                )
              )
            )
          )
        : null,
      card.rows.map(row =>
        h(
          'div',
          { 'data-double-row': row.key, key: row.key, style: { display: 'grid', gap: 8, gridTemplateColumns: '120px minmax(0, 1fr)', padding: '2px 10px' } },
          h('div', { style: { ...dblMuted, fontSize: '0.6875rem' } }, row.label),
          h('div', { style: { overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' } }, row.value)
        )
      ),
      h(
        'details',
        { 'data-double-raw': '', style: { padding: '6px 10px 0' } },
        h('summary', { style: { ...dblMuted, cursor: 'pointer', fontSize: '0.6875rem' } }, 'Exact call (ids)'),
        h('pre', { style: { fontFamily: dblMono, fontSize: '0.6875rem', margin: '4px 0 0', overflowX: 'auto', whiteSpace: 'pre-wrap' } }, `double · ${card.tool}\n${item.call.raw}`)
      )
    ),
    h(
      'footer',
      { 'data-double-actions': '', style: { alignItems: 'center', borderTop: '1px solid var(--ui-stroke-tertiary)', display: 'flex', flexWrap: 'wrap', gap: 8, padding: '8px 10px' } },
      line ? h('div', { 'data-double-status': status.kind, style: { color: line.colour || 'var(--ui-text-secondary, inherit)', flex: 1, fontSize: '0.75rem', fontWeight: 500, minWidth: 200 } }, line.text) : h('div', { style: { flex: 1 } }),
      editable ? dblButton(c, 'secondary', { 'data-action': 'reject', key: 'reject', onClick: () => decide('deny') }, 'Reject') : null,
      editable ? dblButton(c, danger ? 'danger' : 'primary', { 'data-action': 'approve', key: 'approve', onClick: () => decide('once') }, 'Approve') : null
    )
  )
}

/** Above every composer: the Double approvals Hermes is asking in THIS chat (the id the app hands the composer), each as one card. */
export function doubleComposerTopView(store, useComposerSession) {
  return function EstmereDoubleComposerTop() {
    const { sessionId } = useComposerSession()

    useSyncExternalStore(store.subscribe, store.snapshot)
    useEffect(() => store.retain(sessionId), [sessionId])

    const [, tick] = useState(0)
    const items = sessionId ? store.cardsFor(sessionId) : []
    const settling = items.some(item => item.status === 'approved' || item.status === 'rejected')

    useEffect(() => {
      if (!settling) return undefined

      const timer = setTimeout(() => tick(n => n + 1), 6100)

      return () => clearTimeout(timer)
    }, [settling, items.length])

    return items.length ? h('div', { 'data-estmere-double-top': '' }, items.map(item => h(DoubleCardView, { item, key: item.requestId, sessionId, store }))) : null
  }
}
