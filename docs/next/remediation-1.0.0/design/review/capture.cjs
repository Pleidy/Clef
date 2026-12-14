const path = require('node:path'),
  { pathToFileURL } = require('node:url')
const { chromium } = require(
  path.resolve(__dirname, '../../../../../apps/desktop/node_modules/playwright-core'),
)
const root = path.resolve(__dirname, '..')
const base = pathToFileURL(root + '/index.html').href
const scenes = [
  'new',
  'chat',
  'access',
  'model',
  'effort',
  'dispatch',
  'inbox',
  'brand',
  'pair',
  'mobile',
  'batch',
  'detail',
  'expanded',
  'confirm',
  'failed',
  'success',
]
const bad = [],
  log = []
;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const pg = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
    pg.setDefaultTimeout(2000)
    pg.on('pageerror', (e) => bad.push(e.message))
    pg.on('requestfailed', (r) => bad.push(r.url().slice(0, 140)))
    for (const [w, h, size] of [
      [1440, 900, 'wide'],
      [860, 580, 'small'],
    ]) {
      await pg.setViewportSize({ width: w, height: h })
      for (const theme of ['light', 'dark']) {
        for (const id of scenes) {
          const s =
            {
              batch: 'dispatch',
              detail: 'dispatch',
              expanded: 'chat',
              confirm: 'pair',
              failed: 'pair',
              success: 'mobile',
            }[id] || id
          const name = `${id}-${theme}-${size}`
          await pg.goto(base + `?plain=1&scene=${s}&theme=${theme}&size=${size}`)
          const click = (action) => pg.locator(`[data-act="${action}"]`).first().click()
          if (id === 'batch') await click('try-batch')
          if (id === 'detail') await click('expand:dispatch')
          if (id === 'expanded') {
            await click('expand:0-1')
            await click('expand:log10')
          }
          if (id === 'confirm') {
            for (let i = 0; i < 3; i++) await click('pair-next')
          }
          if (id === 'success') await click('mobile-ok')
          if (id === 'failed') {
            await click('fault')
            await click('failed')
          }
          await pg.evaluate(async () => {
            await document.fonts.ready
            await Promise.all(Array.from(document.images, (i) => (i.src ? i.decode() : null)))
          })
          const result = await pg.evaluate(() => {
            const report = [],
              sel = (s) => document.querySelector(s)
            for (const el of document.querySelectorAll(
              '#window,#bounds,.pop,.hero,.surface,.dock,.composer,.reading,.toolsline,.prefs,.profrow,.devices,.phone,.callout,.pairbox,.pairmore,.steps,.modalwash,.item,.bubble,.context,.workspace,.mainflow,.formgrid,.summary,.action,.phonebody,.prefbody,.samples,.switchrow,.fieldbox,.thread',
            )) {
              const r = el.getBoundingClientRect()
              if (el.scrollWidth > el.clientWidth + 2)
                report.push([el.className, el.scrollWidth, el.clientWidth])
              if (
                el.matches('.pop,.dock,.phone,.surface,.hero,.devices,.mainflow,.composer') &&
                (r.left < -0.5 ||
                  r.top < -0.5 ||
                  r.bottom > window.innerHeight + 0.5 ||
                  r.right > window.innerWidth + 0.5)
              )
                report.push([el.className, JSON.stringify(r)])
            }
            if (
              sel('.pop.access') &&
              sel('.pop').getBoundingClientRect().bottom >
                sel('[data-act="access"]').getBoundingClientRect().top
            )
              report.push('popover overlaps trigger')
            const messages = sel('.messages')
            if (messages && messages.scrollHeight - messages.clientHeight - messages.scrollTop > 44) {
              if (!sel('.scrollbtn.show')) report.push('missing scroll-to-bottom button')
            }
            if (sel('.pop') && sel('.pop').scrollHeight > sel('.pop').clientHeight + 1) {
              report.push('clipped initial menu')
            }
            return {
              report,
              menu: sel('.pop')
                ? [sel('.pop').offsetTop, sel('.pop').clientHeight, sel('.pop').scrollHeight]
                : null,
              scroll: sel('.prefs')
                ? sel('.prefs').scrollHeight - sel('.prefs').clientHeight
                : sel('.messages')
                  ? sel('.messages').scrollHeight - sel('.messages').clientHeight
                  : 0,
            }
          })
          if (result.report.length) bad.push([name, result.report])
          log.push({ name, ...result })
          await pg.mouse.move(1, 1)
          if (process.argv.includes('--write'))
            await pg.screenshot({
              path: path.join(root, 'screens', name + '.png'),
              animations: 'disabled',
            })
        }
      }
    }
    console.log('Total', log.length, 'errors', bad.length, JSON.stringify(bad).slice(0, 1200))
    console.log(
      log
        .filter((x) => x.name.includes('light-'))
        .map((x) => [x.name, x.menu || '-', x.scroll].join(' '))
        .join('\n'),
    )

    if (bad.length) process.exitCode = 1
  } finally {
    await browser.close()
  }
})()
