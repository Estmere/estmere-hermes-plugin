// node scripts/shoot-xlsx.mjs <out dir> <vite base url>
//   env: HERMES_DESKTOP (checkout's apps/desktop), GW (http base of a real Hermes gateway), GW_TOKEN (its throwaway dashboard token), CHAT_A, CHAT_B (two session
//        ids on that gateway), DIR (folder on the gateway's machine holding generated-forecast.xlsx, fetched-close.xlsm, fetched-damaged.xlsx), MODE (light|dark)
// Drives harness/xlsx.html: clicks the plugin's View button on the app's own MEDIA file cards, checks what the viewer shows, writes screenshots + facts.json.
// The bridge bindings do what Electron's main process does: authenticated GETs to the gateway's /api/fs/read-data-url and /api/fs/download. Every request is logged.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const { chromium } = createRequire(`${process.env.HERMES_DESKTOP}/package.json`)('@playwright/test')
const out = process.argv[2] ?? 'shots'
const base = process.argv[3] ?? 'http://127.0.0.1:5194'
const { CHAT_A, CHAT_B, DIR, GW, GW_TOKEN } = process.env
const mode = process.env.MODE ?? 'light'

fs.mkdirSync(path.join(out, 'downloads'), { recursive: true })

const requests = []
const facts = { mode, requests, steps: [] }
const gwGet = async p => {
  const res = await fetch(`${GW}${p}`, { headers: { Authorization: `Bearer ${GW_TOKEN}` } })

  requests.push({ path: p.replace(DIR, '<DIR>'), status: res.status })

  return res
}

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? undefined })
const context = await browser.newContext({ colorScheme: mode, deviceScaleFactor: 1.5, viewport: { height: 1100, width: 1500 } })

await context.addInitScript(m => {
  localStorage.setItem('hermes-desktop-mode-v1', m)
  localStorage.setItem('hermes-desktop-theme-v2', 'nous-alt')
  localStorage.setItem('hermes.desktop.interfaceMode.v1', 'simple')
}, mode)
await context.exposeBinding('__bridgeApi', async (_src, req) => {
  const p = String(req.path) + (req.profile ? `&profile=${encodeURIComponent(req.profile)}` : '')
  const res = await gwGet(p)
  const body = await res.text()

  if (!res.ok) throw new Error(`HTTP ${res.status}: ${body.slice(0, 120)}`)

  return JSON.parse(body)
})
await context.exposeBinding('__bridgeSave', async (_src, req) => {
  const res = await gwGet(`/api/fs/download?path=${encodeURIComponent(req.path)}${req.sessionId ? `&session_id=${encodeURIComponent(req.sessionId)}` : ''}`)

  if (!res.ok) throw new Error(`HTTP ${res.status}`)

  const bytes = Buffer.from(await res.arrayBuffer())
  const dest = path.join(out, 'downloads', req.suggestedName)

  fs.writeFileSync(dest, bytes)
  facts.steps.push({ download: req.suggestedName, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length })

  return { saved: true }
})

const page = await context.newPage()
const errors = []

page.on('pageerror', e => errors.push(String(e)))
page.on('console', m => (/estmere/i.test(m.text()) || (m.type() === 'error' && !/ERR_NETWORK_CHANGED/.test(m.text()))) && console.log('   console:', m.text().slice(0, 200)))

const shot = async name => page.screenshot({ path: path.join(out, `${name}-${mode}.png`) })
const vtext = sel => page.evaluate(s => document.querySelector(`[data-estmere-xlsx-viewer] ${s}`)?.textContent ?? null, sel)
const viewBtn = (pane, name) => page.locator(`[data-pane="${pane}"] div:has(> span[title$="/${name}"]) > [data-estmere-xlsx-open]`)
const openView = async (pane, name) => {
  await viewBtn(pane, name).click()
  await page.waitForSelector('[data-estmere-xlsx-viewer]')
  await page.waitForFunction(() => {
    const r = document.querySelector('[data-estmere-xlsx-viewer] [data-xv="revision"]')?.textContent ?? ''
    const m = document.querySelector('[data-estmere-xlsx-viewer] [data-xv="message"]')?.textContent ?? ''

    return /rev [0-9a-f]{12}/.test(r) && !/^Reading/.test(m) ? true : /Not opened/.test(r) || (/Click inside/.test(m))
  }, null, { timeout: 30000 })
}
const close = async () => {
  await page.click('[data-estmere-xlsx-viewer] [data-xv="close"]')
  await page.waitForSelector('[data-estmere-xlsx-viewer]', { state: 'detached' })
}
const step = async (name, fn) => {
  const before = requests.length

  try {
    const got = await fn()

    facts.steps.push({ name, ok: true, requests: requests.slice(before), ...got })
    console.log('ok  ', name, JSON.stringify(got ?? {}).slice(0, 300))
  } catch (error) {
    facts.steps.push({ error: String(error).slice(0, 400), name, ok: false })
    console.log('FAIL', name, String(error).slice(0, 300))
    await shot(`${name}-FAILED`).catch(() => undefined)
  }
}

// a cold Vite or Chrome's ERR_NETWORK_CHANGED can drop one of the page's many module loads: reload a few times before giving up
const url = `${base}/harness/xlsx.html?a=${encodeURIComponent(CHAT_A)}&b=${encodeURIComponent(CHAT_B)}&dir=${encodeURIComponent(DIR)}`
let ready = false

for (let attempt = 1; attempt <= 6 && !ready; attempt++) {
  try {
    await page.goto(url, { timeout: 180000, waitUntil: 'load' })
    await page.waitForSelector('[data-harness-ready="yes"],[data-harness-ready="error"]', { timeout: 90000 })
    ready = true
  } catch (error) {
    console.log(`page not ready (attempt ${attempt}): ${String(error).split('\n')[0].slice(0, 160)}`)
  }
}

if (!ready) {
  await shot('00-not-ready').catch(() => undefined)
  throw new Error(`harness never became ready: ${errors.slice(0, 2).join(' | ')}`)
}

if ((await page.getAttribute('[data-harness-ready]', 'data-harness-ready')) === 'error') throw new Error(await page.textContent('[data-harness-error]'))

await step('cards', async () => {
  await page.waitForSelector('[data-pane="b"] [data-estmere-xlsx-open]', { timeout: 30000 })
  await shot('01-chats-with-view-buttons')

  return { buttonsA: await page.locator('[data-pane="a"] [data-estmere-xlsx-open]').count(), buttonsB: await page.locator('[data-pane="b"] [data-estmere-xlsx-open]').count() }
})

await step('generated', async () => {
  await openView('a', 'generated-forecast.xlsx')
  await page.click('[data-estmere-xlsx-viewer] td[data-cell="D5"]')
  await shot('02-generated-workbook')

  const got = { D5: await vtext('td[data-cell="D5"]'), fx: await vtext('[data-xv="fx"]'), notes: await vtext('[data-xv="notes"]'), revision: await vtext('[data-xv="revision"]'), B3: await vtext('td[data-cell="B3"]'), A2: await vtext('td[data-cell="A2"]') }

  await close()

  return got
})

await step('fetched', async () => {
  await openView('a', 'fetched-close.xlsm')
  await page.click('[data-estmere-xlsx-viewer] td[data-cell="C6"]')
  await shot('03-fetched-workbook')
  await page.fill('[data-estmere-xlsx-viewer] [data-xv="search"]', 'margin')
  await page.click('[data-estmere-xlsx-viewer] [data-xv="zoom-in"]')
  await page.click('[data-estmere-xlsx-viewer] [data-xv="zoom-in"]')
  await shot('04-fetched-search-zoom')

  const got = { B4: await vtext('td[data-cell="B4"]'), B8: await vtext('td[data-cell="B8"]'), fx: await vtext('[data-xv="fx"]'), hits: await vtext('[data-xv="hits"]'), notes: await vtext('[data-xv="notes"]'), tabs: await page.locator('[data-estmere-xlsx-viewer] [role="tab"]').allTextContents(), zoom: await vtext('[data-xv="zoom"]') }

  await page.click('[data-estmere-xlsx-viewer] [data-sheet="2"]')
  await page.waitForFunction(() => document.querySelector('[data-estmere-xlsx-viewer] td[data-cell="A1"]')?.textContent === '42')
  got.hiddenSheetA1 = await vtext('td[data-cell="A1"]')
  await shot('05-hidden-sheet-tab')

  // Refresh: unchanged, then the file changes on the gateway's disk (a new revision is read; the copy before is kept until then)
  await page.click('[data-estmere-xlsx-viewer] [data-xv="refresh"]')
  await page.waitForFunction(() => /unchanged/.test(document.querySelector('[data-estmere-xlsx-viewer] [data-xv="revision"]')?.textContent ?? ''))
  got.refresh1 = await vtext('[data-xv="revision"]')
  fs.copyFileSync(path.join(DIR, 'fetched-close.xlsm'), path.join(out, 'fetched-close.orig.xlsm'))
  fs.copyFileSync(path.join(DIR, 'generated-forecast.xlsx'), path.join(DIR, 'fetched-close.xlsm'))
  await page.click('[data-estmere-xlsx-viewer] [data-xv="refresh"]')
  await page.waitForFunction(() => /updated/.test(document.querySelector('[data-estmere-xlsx-viewer] [data-xv="revision"]')?.textContent ?? ''))
  got.refresh2 = await vtext('[data-xv="revision"]')
  got.tabsAfter = await page.locator('[data-estmere-xlsx-viewer] [role="tab"]').allTextContents()
  await shot('06-refreshed-new-revision')
  fs.copyFileSync(path.join(out, 'fetched-close.orig.xlsm'), path.join(DIR, 'fetched-close.xlsm'))

  await page.click('[data-estmere-xlsx-viewer] [data-xv="download"]')
  await page.waitForFunction(() => document.querySelector('[data-estmere-xlsx-viewer] [data-xv="download"]')?.textContent === 'Saved')
  await close()

  return got
})

await step('damaged', async () => {
  await openView('a', 'fetched-damaged.xlsx')
  await shot('07-damaged-fallback')

  const got = { message: await vtext('[data-xv="message"]'), revision: await vtext('[data-xv="revision"]') }

  await close()

  return got
})

await step('unfocused-chat-refused', async () => {
  await openView('b', 'fetched-close.xlsm')
  await shot('08-unfocused-chat-refused')

  const got = { message: await vtext('[data-xv="message"]') }

  await close()

  return got
})

await step('chat-b-focused', async () => {
  await page.evaluate(id => window.__focus(id), CHAT_B)
  await openView('b', 'fetched-close.xlsm')

  const got = { B7: await vtext('td[data-cell="B7"]'), revision: await vtext('[data-xv="revision"]') }

  await shot('09-chat-b-own-session')
  await close()

  return got
})

facts.errors = errors.slice(0, 5)
fs.writeFileSync(path.join(out, 'facts.json'), JSON.stringify(facts, null, 2))
console.log('requests:', JSON.stringify(requests))
console.log(errors.length ? `PAGE ERRORS: ${errors[0].slice(0, 200)}` : 'no page errors')
await browser.close()
process.exit(facts.steps.some(s => s.ok === false) ? 1 : 0)
