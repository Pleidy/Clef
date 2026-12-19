// Playwright disables native occlusion. Simulate the renderer event here,
// and exercise real BrowserWindow.hide()/show() in window.mjs.
export async function occlude(page) {
  await page.evaluate(async () => {
    const paint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    try {
      Object.defineProperty(document, 'hidden', { value: true, configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
      await paint()
    } finally {
      delete document.hidden
      document.dispatchEvent(new Event('visibilitychange'))
      await paint()
    }
  })
}
