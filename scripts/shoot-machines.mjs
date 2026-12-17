// node scripts/shoot-machines.mjs <out dir> <vite base url>   (env HERMES_DESKTOP = the checkout's apps/desktop, CHROME = a Chrome binary)
// Drives harness/machines.html: before (no plugin) and after (this plugin) with the Estmere server active, and on This device (the notice).
// Writes screenshots plus facts.json (what is visible), and exits 1 if This device is still visible with the plugin, or the server is ever hidden.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

const { chromium } = createRequire(`${process.env.HERMES_DESKTOP}/package.json`)('@playwright/test')
const out = process.argv[2] ?? 'shots'
const base = process.argv[3] ?? 'http://127.0.0.1:5194'

fs.mkdirSync(out, { recursive: true })

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? undefined })
const facts = {}
let failed = 0

const visible = (page, selector) =>
  page.evaluate(sel => [...document.querySelectorAll(sel)].some(el => el.getClientRects().length > 0 && getComputedStyle(el).display !== 'none'), selector)

async function scenario(name, params, check) {
  const context = await browser.newContext({ colorScheme: 'light', deviceScaleFactor: 2, viewport: { height: 700, width: 640 } })

  await context.addInitScript(() => {
    localStorage.setItem('hermes-desktop-theme-v2', 'nous-alt')
    localStorage.setItem('hermes.desktop.interfaceMode.v1', 'simple')
  })

  const page = await context.newPage()
  const errors = []

  page.on('pageerror', e => errors.push(String(e)))
  page.on('console', m => m.type() === 'warning' && m.text().includes('[estmere]') && errors.push(m.text()))
  await page.goto(`${base}/harness/machines.html?${new URLSearchParams(params)}`, { timeout: 240_000, waitUntil: "domcontentloaded" })
  await page.waitForSelector('[data-harness-ready]', { timeout: 120_000 })
  await page.waitForSelector('[data-slot="profile-rail-gateway"]', { state: 'attached', timeout: 30_000 })
  await page.waitForTimeout(1500)
  await page.screenshot({ path: path.join(out, `${name}-rail.png`) })
  await page.click('[data-slot="connection-switcher"] button')
  await page.waitForSelector('[data-slot="dropdown-menu-radio-item"]', { state: 'attached' })
  await page.waitForTimeout(400)
  await page.screenshot({ path: path.join(out, `${name}-picker-open.png`) })

  const row = {
    localPickerRowVisible: await visible(page, '[data-slot="dropdown-menu-radio-item"]:has([data-connection-kind="local"])'),
    localRailVisible: await visible(page, '[data-slot="profile-rail-gateway"][data-connection-id="local"]'),
    noticeText: await page.evaluate(() => [...document.querySelectorAll('[role="status"], [role="alert"]')].map(n => n.textContent).join(' | ')),
    pageErrors: errors,
    serverPickerRowVisible: await visible(page, '[data-slot="dropdown-menu-radio-item"]:has([data-connection-kind="remote"])'),
    serverRailVisible: await visible(page, '[data-slot="profile-rail-gateway"][data-connection-id="estmere-ws"]'),
    styleRules: await page.evaluate(() => document.querySelector('style[data-estmere-hide-this-device]')?.textContent ?? null)
  }

  facts[name] = row
  const problems = check(row)

  if (problems.length) {
    failed += 1
    console.log(`FAIL ${name}: ${problems.join('; ')}`)
  } else {
    console.log(`ok   ${name}`)
  }

  await context.close()
}

await scenario('before-no-plugin', { active: 'estmere-ws', plugin: 'none' }, r => [
  ...(r.localRailVisible ? [] : ['This device should be visible without the plugin (rail)']),
  ...(r.localPickerRowVisible ? [] : ['This device should be visible without the plugin (picker)'])
])
await scenario('after-plugin', { active: 'estmere-ws', plugin: 'new' }, r => [
  ...(r.localRailVisible ? ['This device still visible in the rail'] : []),
  ...(r.localPickerRowVisible ? ['This device still visible in the picker'] : []),
  ...(r.serverPickerRowVisible ? [] : ['server hidden in the picker']),
  ...(r.pageErrors.length ? r.pageErrors : [])
])
await scenario('on-this-device-plugin', { active: 'local', plugin: 'new' }, r => [
  ...(r.serverRailVisible || r.serverPickerRowVisible ? [] : ['server hidden']),
  ...(/You are on This device/.test(r.noticeText) ? [] : [`no notice (${r.noticeText})`])
])

fs.writeFileSync(path.join(out, 'facts.json'), JSON.stringify(facts, null, 2))
await browser.close()
process.exit(failed ? 1 : 0)
