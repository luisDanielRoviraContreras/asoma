import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const at = path => fileURLToPath(new URL(path, import.meta.url))
const browser = await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } })
await page.goto(`file://${at('invitacion.html')}`)
await page.evaluate(() => document.fonts.ready)
await page.screenshot({ path: at('../public/invitacion.png') })
await browser.close()
