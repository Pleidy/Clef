const path = require('node:path'),
  { pathToFileURL } = require('node:url')
const { chromium } = require(
  path.resolve(__dirname, '../../../../../apps/desktop/node_modules/playwright-core'),
)
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..')
const base = pathToFileURL(process.argv[2] || path.join(root, 'index.html')).href
;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const errors = []
  let count = 0
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'zh-CN' })
    page.setDefaultTimeout(1900)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('requestfailed', (r) => errors.push(r.url().slice(0, 95)))
    page.on('request', (r) => {
      if (r.url().startsWith('http')) errors.push('Nonlocal request')
    })
    const has = async (sel, v = true) => {
      assert.equal(await page.locator(sel).first().isVisible(), v, sel)
      count++
    }
    const check = async (sel, x) => {
      assert.match(await page.locator(sel).first().textContent(), x, sel)
      count++
    }
    const click = (action) => page.locator(`[data-act="${action}"]:visible`).first().click()
    const send = async (t) => {
      await page.fill('#message', t)
      await page.press('#message', 'Enter')
    }
    const run = async () => {
      await has('.hero')
      await has('select, datalist', false)
      await click('reference')
      await has('#reference[open]')
      await page.evaluate(() =>
        Promise.all(Array.from(document.querySelectorAll('#reference img'), (i) => i.decode())),
      )
      await click('close-reference')
      await click('go:chat')
      await has('.thread', false)
      await click('expand:0-1')
      await has('.thread')
      await has('.thread pre', false)
      await click('expand:log10')
      await check('.thread pre', /main/)
      await click('expand:0-1')
      await has('.thread', false)
      await click('go:access')
      await has('.pop.access')
      await check('.pop.access', /帮我批准/)
      await click('access-set:0')
      await check('[data-act=access]', /请求批准/)
      await click('access')
      await click('access-set:2')
      await has('.sheet')
      await click('dismiss')
      await check('[data-act=access]', /请求批准/)
      await click('access')
      await click('access-set:2')
      await click('approve')
      await check('[data-act=access]', /完全访问/)
      await click('access')
      await page.keyboard.press('Escape')
      await has('.pop', false)
      await click('add')
      await click('limits')
      await click('limit:只读')
      await check('.toolsline', /只读/)
      await click('limits')
      await click('limit:无')
      await click('go:model')
      await has('.pop.models')
      await page.fill('#filter', '6.1')
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Enter')
      await check('[data-act=profile-model]', /6.1/)
      await check('[data-act=profile-effort]', /跟随默认/)
      await click('profile-effort')
      await has('[data-act="effort:4"]', false)
      await click('effort:2')
      await click('save-profile')
      await click('go:new')
      await check('.toolsline', /6.1 Sol.*高/)
      await click('quick-model')
      await click('quick-models')
      await click('select-model:0')
      await click('quick-model')
      await click('quick-effort')
      await click('effort:3')
      await check('.toolsline', /6.3 Astra.*极高/)
      await click('project')
      await click('choose-project:临时工作区')
      await check('.hero', /有什么可以帮你/)
      await click('project')
      await click('choose-project:Clef')
      for (const prompt of [
        '分析这个项目',
        '不要派发 Claude 子会话',
        '解释「派发」的意思',
        '日志：派发 Claude 子会话检查测试',
        '直接处理',
      ]) {
        await send(prompt)
        await has('.reading .callout', false)
      }
      await page.fill('#message', '@')
      await click('who:Claude')
      await has('.reading .callout', false)
      await send('派发 Claude 子会话检查测试')
      await check('.callout', /Claude/)
      await check('.context', /main/)
      await click('go:new')
      await send('派发两个子会话分别处理界面和测试')
      await check('.callout', /待确认/)
      await click('decline-plan')
      await has('.callout', false)
      await send('派发两个子会话分别处理界面和测试')
      await click('accept-plan')
      await check('.callout', /尚未合并/)
      await click('go:dispatch')
      await click('expand:dispatch')
      await check('.callout .thread', /\.clef\/worktrees/)
      await click('try-batch')
      await check('.callout', /独立额度/)
      await check('.context', /main/)
      await click('accept-plan')
      await check('.callout', /尚未合并/)
      await click('go:inbox')
      await check('.callout', /请求批准/)
      await click('expand:diff')
      await click('deny')
      await check('.callout', /已拒绝/)
      await click('go:pair')
      for (const s of [/手机已打开配对页/, /正在建立连接/, /核对数字/, /已连接/]) {
        await click('pair-next')
        await check('.pairguide h2', s)
      }
      await click('pair-next')
      await click('revoke')
      await check('.pairguide h2', /等待手机扫码/)
      await click('fault')
      await click('failed')
      await check('.pairguide h2', /无法连接电脑/)
      await click('pair-next')
      await check('.pairguide h2', /正在建立连接/)
      await click('fault')
      await click('expired')
      await check('.pairguide h2', /已过期/)
      await click('pair-next')
      await click('go:mobile')
      await click('mobile-app')
      await check('.sheet', /未找到 Clef/)
      await page.locator('.sheet [data-act=mobile-web]').click()
      await click('mobile-ok')
      await check('.devices', /配对成功/)
      await click('mobile-retry')
      await check('.devices', /已恢复/)
      await click('go:brand')
      await has('.logocard.pick img')
      await click('go:model')
      await click('custom')
      await page.fill('#custom-id', 'sample-model')
      await click('set-custom')
      await check('[data-act=profile-model]', /sample-model/)
      await click('cancel-profile')
    }
    await page.goto(base)
    await run()
    await page.goto(base + '?theme=dark&size=small#new')
    await run()
    assert.deepEqual(errors, [])
    console.log(
      'OK',
      count,
      'assertions, 2 runs, 0 script or resource errors, 0 HTTP requests',
      base.slice(-35),
    )
  } catch (e) {
    console.error('script/resource errors', errors)
    throw e
  } finally {
    await browser.close()
  }
})()
