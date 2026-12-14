import { chromium } from 'playwright-core'
import { preview } from 'vite'

export async function withPreview(run) {
  const server = await preview({ preview: { host: '127.0.0.1', port: 0 } })
  const pids = new Set()
  let browser
  try {
    browser = await chromium.launch()
    const cdp = await browser.newBrowserCDPSession()
    const register = async () => {
      const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
      for (const process of processInfo) pids.add(process.id)
    }
    await register()
    const page = await browser.newPage({ viewport: { width: 1230, height: 950 }, timezoneId: 'Asia/Shanghai' })
    page.setDefaultTimeout(5000)
    page.on('pageerror', error => { console.error(error); process.exitCode = 1 })
    const visit = async (view, theme, params = '') => {
      await page.goto(server.resolvedUrls.local[0] + '?view=' + view + '&theme=' + theme + params)
      await page.locator('main .du').waitFor({ state: 'attached' })
      await register()
    }
    await run(page, visit)
    await register()
  } finally {
    console.log('Preview PID', process.pid, 'Browser PIDs', [...pids].join(','))
    await browser?.close()
    await server.close()
  }
}
