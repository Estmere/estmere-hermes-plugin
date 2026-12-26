// node scripts/shoot-card.mjs <out dir> <vite base url>   (env HERMES_DESKTOP = the checkout's apps/desktop, CHROME = a Chrome binary)
// Drives harness/card.html: the card before and after, light and dark; for the after card also with every exact-field fold opened.
// Writes screenshots plus facts.json (card height, folds and whether they start closed), and exits 1 on a page error or a fold that starts open.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

const { chromium } = createRequire(`${process.env.HERMES_DESKTOP}/package.json`)('@playwright/test')
const out = process.argv[2] ?? 'shots'
const base = process.argv[3] ?? 'http://127.0.0.1:5195'

fs.mkdirSync(out, { recursive: true })

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? undefined })
const facts = {}
let failed = 0

async function shoot(which, scheme) {
  const context = await browser.newContext({ colorScheme: scheme, deviceScaleFactor: 2, viewport: { height: 900, width: 760 } })
  const page = await context.newPage()
  const errors = []

  page.on('pageerror', e => errors.push(String(e)))
  await page.goto(`${base}/harness/card.html?ui=${which}`, { timeout: 240_000, waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-harness-ready]', { timeout: 120_000 })
  await page.waitForSelector('[data-change-set-body]', { state: 'attached', timeout: 30_000 })
  await page.waitForTimeout(800)

  const card = page.locator('[data-harness-card]')
  const row = {
    folds: await page.evaluate(() => [...document.querySelectorAll('details[data-exact-fields]')].map(d => ({ count: d.dataset.exactFields, open: d.open, summary: d.querySelector('summary')?.textContent }))),
    height: (await card.boundingBox()).height,
    pageErrors: errors
  }

  await card.screenshot({ path: path.join(out, `${which}-${scheme}.png`) })
  // The card body scrolls past a max height; a second shot with the clamp lifted shows the whole card (fold, Why, fingerprint).
  await page.evaluate(() => { for (const el of document.querySelectorAll('[data-harness-card] *')) if (getComputedStyle(el).maxHeight !== 'none') el.style.maxHeight = 'none' })
  await page.waitForTimeout(200)
  row.fullHeight = (await card.boundingBox()).height
  // an element screenshot paints only what fits the viewport: make it as tall as the whole card
  const tall = async () => page.setViewportSize({ height: Math.min(12_000, Math.ceil((await card.boundingBox()).height) + 80), width: 760 })
  await tall()
  await card.screenshot({ path: path.join(out, `${which}-${scheme}-full.png`) })
  if (row.folds.length) {
    for (const s of await page.locator('details[data-exact-fields] > summary').all()) await s.click()
    await page.waitForTimeout(300)
    await tall()
    row.openedHeight = (await card.boundingBox()).height
    await card.screenshot({ path: path.join(out, `${which}-${scheme}-opened.png`) })
  }

  // a bundle: also the third set's page, reached with its jump button in the set list
  if (await page.locator('[data-bundle-jump="3"]').count()) {
    await page.locator('[data-bundle-jump="3"]').click()
    await page.waitForTimeout(300)
    await tall()
    row.bundlePage = await page.evaluate(() => document.querySelector('[data-bundle-page]')?.getAttribute('data-bundle-page'))
    await card.screenshot({ path: path.join(out, `${which}-${scheme}-set3.png`) })
  }
  facts[`${which}-${scheme}`] = row
  const problems = [...errors, ...row.folds.filter(f => f.open).map(f => `fold ${f.summary} starts open`)]

  if (problems.length) {
    failed += 1
    console.log(`FAIL ${which}-${scheme}: ${problems.join('; ')}`)
  } else {
    console.log(`ok   ${which}-${scheme} height ${row.height} (full ${row.fullHeight})${row.openedHeight ? ` (opened ${row.openedHeight})` : ''} folds ${JSON.stringify(row.folds)}`)
  }

  await context.close()
}

for (const scheme of ['light', 'dark']) for (const which of ['before', 'after']) await shoot(which, scheme)
fs.writeFileSync(path.join(out, 'facts.json'), JSON.stringify(facts, null, 1) + '\n')
await browser.close()
process.exit(failed ? 1 : 0)
