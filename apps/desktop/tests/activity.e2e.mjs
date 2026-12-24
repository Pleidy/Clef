// Run in apps/desktop. The existing shell fixture isolates Electron and the renderer uses stub IPC.
import assert from 'node:assert/strict'
import { mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import electron from 'electron'
import { _electron } from 'playwright-core'
import { build } from 'vite'

using tmp = mkdtempDisposableSync('/tmp/clef-activity-')
const home = tmp.path
await build({ configFile: false, base: './', logLevel: 'error', build: { outDir: home, cssCodeSplit: false,
  rolldownOptions: { input: resolve('tests/activity-window.jsx'), output: { entryFileNames: 'session.js', assetFileNames: '[name][extname]' } } } })
writeFileSync(join(home, 'index.html'), `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="style.css">
<div id="root" class="shell-page" style="height:100vh"></div><script>
window.clef = {
 taskSetup: async () => ({routes:['agy','codex','claude'].map(id=>({id,name:id,route:{kind:'native',driver:id},presets:[]}))}),
 taskModels: async () => [{id:'default',label:'Default',efforts:[]}],
 taskAction: async a => {calls.push(a);return {status:'accepted'}},
 providerAdmin: async a => {calls.push(a);return {kind:'ok'}}
}</script><script type="module" src="session.js"></script></html>`)
writeFileSync(join(home, 'main.mjs'), `import {app,BrowserWindow} from 'electron'
app.setActivationPolicy('prohibited')
app.whenReady().then(() => {
  const win = new BrowserWindow({width:920,height:820,show:false,focusable:false,webPreferences:{backgroundThrottling:false}})
  win.loadURL(new URL('index.html', import.meta.url).href)
})`)
const app = await _electron.launch({ executablePath: electron, args: [resolve('tests/shell-fixture.mjs'), '--use-mock-keychain'],
  cwd: home, env: { HOME: home, TMPDIR: home, CLEF_DATA_DIR: home, FIXTURE_MAIN: pathToFileURL(join(home, 'main.mjs')).href } })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(7000)
  page.on('pageerror', e => console.error(e.message))
  await page.waitForFunction(() => typeof window.show === 'function')
  const show = async (name, i) => {
    await page.evaluate(([name, i]) => window.show(name, i), [name, i])
    await page.locator('.task-editor .du-entry').waitFor()
    await delay(180)
  }
  const capture = async name => {
    if (!process.env.CLEF_TEST_SHOTS) return
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme })
      await page.mouse.move(1, 1)
      await delay(160)
      await page.screenshot({ path: join(process.env.CLEF_TEST_SHOTS, name + '-' + colorScheme + '.png') })
    }
  }
  const timeline = page.locator('.timeline')
  const latest = page.locator('.latest-anchor button')
  const gap = () => timeline.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)
  const top = () => timeline.evaluate(el => el.scrollTop)
  await show('stopped')
  await page.locator('.step .cf-dot[data-state="stopped"]').waitFor()
  assert.equal(await page.locator('.step strong').innerText(), '已中断')
  await show('stream')
  assert.match(await page.locator('.running-line').innerText(), /正在运行 pnpm test/)
  assert.match(await page.locator('.chat-actions > summary').innerText(), /正在运行 pnpm test/)
  await page.waitForFunction(() => document.querySelector('.timeline')?.scrollTop > 100)
  await page.mouse.move(450, 300)
  await timeline.evaluate(el => { el.scrollTop -= 12 })
  await latest.waitFor()
  await delay(100)
  const y = await top()
  await page.evaluate(() => { append('start', 3); append('thinking', 1, 'reasoningSummary'); append('new', 1) })
  await page.getByText('回到最新', { exact: false }).waitFor()
  await delay(180)
  assert.equal(await top(), y)
  assert.equal(await latest.locator('b').innerText(), '1')
  await capture('latest')
  await latest.click()
  await latest.waitFor({ state: 'hidden' })
  assert.ok(await gap() < 2)
  const summary = page.locator('.chat-actions > summary').first()
  const before = (await summary.boundingBox()).y
  await summary.click()
  await delay(160)
  assert.ok(Math.abs((await summary.boundingBox()).y - before) < 2)
  const output = page.locator('.du-step summary')
  const offset = (await output.boundingBox()).y
  await output.click()
  await delay(160)
  assert.ok(Math.abs((await output.boundingBox()).y - offset) < 2)
  await latest.click()
  await page.evaluate(() => append('new', 3))
  await delay(200)
  assert.ok(await gap() < 2)
  await show('history')
  await latest.waitFor()
  assert.equal(await top(), 85)
  assert.equal(await latest.locator('b').count(), 0)
  await show('actions')
  await page.evaluate(() => resumeHistory())
  await latest.waitFor()
  await delay(160)
  assert.equal(await top(), 85)
  await timeline.evaluate(el => { el.scrollTop = 0 })
  await page.getByText('加载更早的对话').click()
  await page.getByText('历史回复 0', { exact: true }).waitFor()
  assert.equal(await latest.locator('b').count(), 0)
  await page.evaluate(() => jump('turn14'))
  const selected = page.getByText('历史回复 14', { exact: true })
  await selected.waitFor()
  await delay(300)
  const distance = (await selected.boundingBox()).y - (await timeline.boundingBox()).y
  assert.ok(distance >= 0 && distance < 200, 'jump offset ' + distance)
  await show('history', 1)
  await page.keyboard.press('Meta+f')
  await page.locator('.find-bar input').fill('历史回复 0')
  await page.getByText('1 / 1', {exact:true}).waitFor()
  await page.getByText('历史回复 0', {exact:true}).waitFor()
  await page.keyboard.press('Escape')
  await delay(200)
  await show('agy')
  await page.locator('.round-summary').click()
  await page.locator('.chat-actions > summary').filter({hasText:'pnpm test'}).click()
  await page.locator('.native-agents > summary').click()
  await page.locator('.chat-actions .du-step summary').last().click()
  await page.getByText('12 tests passed').waitFor()
  await page.locator('.agent-thread').first().getByText('已结束').waitFor()
  await capture('agy')
  for (const [name, hint] of [['waiting','等待子代理 · 2 个'],['stuck','同一条命令执行了 8 次'],['command','执行命令']]) {
    await show(name)
    if (name === 'waiting') await page.locator('.native-agents > summary').click()
    await page.getByText(hint).first().waitFor()
    if (name === 'stuck') {
      assert.equal(await page.locator('.task-controls strong').innerText(), '可能在原地打转')
      await page.locator('.turn-activity .cf-dot[data-state="waiting"]').waitFor()
      assert.doesNotMatch(await page.locator('.turn-activity').innerText(), /可能卡住|commandExecution|waitingForAgents/)
    } else assert.equal(await page.locator('.stall-hint').count(), 0)
    await capture(name)
  }
  await show('actions')
  await page.locator('.round-summary').click()
  assert.match(await summary.innerText(), /运行了 cat src\/search.ts/)
  await page.locator('.chat-actions > summary').filter({hasText:'运行了 rg query src'}).waitFor()
  await page.locator('.chat-actions > summary').filter({hasText:'git commit'}).waitFor()
  const failure = page.locator('.chat-actions').filter({hasText:'运行了 rg query src'})
  assert.equal(await failure.evaluate(el => el.open), false)
  assert.equal(await failure.locator('summary .command-failure').innerText(), '命令失败，退出码 1')
  await capture('actions')
  await page.locator('.chat-actions > summary button').filter({hasText:'2 项失败'}).press('Enter')
  await page.locator('.du-step.failed details[open]').getByText(/Unused variable/).waitFor()
  const tool = page.locator('.chat-actions .du-step').first()
  assert.equal(await tool.evaluate(el => getComputedStyle(el).borderTopWidth), '0px')
  assert.ok((await tool.locator('summary').boundingBox()).width >= (await tool.boundingBox()).width - 4)
  await capture('failure')
  await failure.locator('summary').click()
  await failure.locator('pre').filter({hasText:'rg query src'}).waitFor()
  await page.keyboard.press('Meta+f')
  await page.locator('.find-bar input').fill('修改文件')
  await page.getByText('1 / 1', {exact:true}).waitFor()
  await page.locator('.chat-actions .du-step summary').filter({hasText:'修改文件'}).waitFor()
  await page.keyboard.press('Escape')
  for (const command of ['git commit','git push','echo checking\n'.repeat(18) + 'git commit',
    'echo checking\n'.repeat(18) + 'git push','git reset --hard','git clean','git rebase','git branch -D topic',
    'rm a', 'sudo make', 'npm publish', 'gh pr create', 'gh pr merge', 'gh issue close']) {
    assert.equal(await page.evaluate(c => actionKind("记录变更", "/bin/bash -lc 'cd app && " + c + "'"), command), 'separate')
  }
  for (const [code, text] of [['exit-required','打开网络设置'],['authentication_failed','去登录'],['请先在终端运行 agy 完成登录，再重试','去登录'],
    ['billing_error','查看额度'],['rate_limit','查看额度'],['server_error','继续'],['overloaded','继续'],['network_error','继续'],
    ['invalid_request','重试'],['model_not_found','更换模型']]) {
    await show('error/' + code)
    const first = page.locator('.execution-failure .turn-menu button').first()
    assert.equal(await first.innerText(), text)
    assert.deepEqual(await page.evaluate(() => calls), [])
    const menu = page.locator('.execution-failure .turn-menu')
    assert.equal(await menu.locator('button').last().innerText(), '已了解')
    const centers = await menu.locator('button, small').evaluateAll(elements => elements.map(el => {
      const rect = el.getBoundingClientRect()
      return rect.y + rect.height / 2
    }))
    assert.ok(Math.max(...centers) - Math.min(...centers) < 2)
    await capture(code.includes('agy') ? 'agy-login' : code)
    await first.click()
    if (text === '更换模型') await page.locator('.model-panel:popover-open').waitFor()
    else {
      const [call] = await page.evaluate(() => calls)
      if (text === '继续') assert.deepEqual(call, { kind:'resume', attemptId:'a', sessionId:'error/' + code + '0', prompt:'继续' })
      if (text === '查看额度') assert.equal(call.settingsPage, 'usage')
      if (text === '打开网络设置') assert.equal(call.claudeNetwork, true)
      if (text === '去登录') assert.deepEqual(call, {kind:'login',driver:code.includes('agy')?'agy':'claude'})
    }
  }
  for (const [i, status] of ['已完成','未验证','等外部','等决定','失败'].entries()) {
    await show('handoff', i)
    await page.locator('.handoff-meta').getByText(status, { exact: true }).waitFor()
    await page.locator('.handoff-toggle').click()
    if (i === 1) await page.locator('.check-evidence').getByText('验证后又改了文件').waitFor()
    if (i === 2 || i === 3) assert.equal(await page.locator('.check-evidence').count(), 0)
    await capture('handoff-' + i)
  }
  await page.setViewportSize({width:1200,height:820})
  await page.evaluate(() => window.liveGrid())
  await page.locator('.approval-log').waitFor()
  await page.locator('.pane-focus').filter({hasText:'正在输出回答'}).waitFor()
  assert.equal(await page.locator('.turn-activity').innerText(),'修改文件')
  assert.match(await page.locator('.approval-log summary').innerText(), /批准了 3 次/)
  assert.match(await page.locator('.op-status').innerText(), /批准了 3 次/)
  assert.equal(await page.locator('.turn-quick button,.requests').count(),0)
  assert.equal(await page.locator('.quick-history li').count(),2)
  assert.ok(await timeline.evaluate(el => el.querySelector('.turn-input').getBoundingClientRect().top - el.getBoundingClientRect().top < 30))
  assert.equal(await timeline.evaluate(el => el.clientWidth),812)
  await page.locator('.chat-actions > summary').click()
  await page.locator('.op-detail .decision-history code').nth(2).waitFor()
  assert.deepEqual(await page.locator('.op-detail .decision-history code').allTextContents(),['test cmd','test bash','test acp'])
  await page.locator('.chat-actions > summary').click()
  await page.locator('.op-detail').first().waitFor({state:'detached'})
  await page.locator('.du-entry textarea').fill('未发送')
  for (const [count,size] of [[2,13],[3,12],[4,10.5],[1,14]]) {
    await page.evaluate(n => window.resizeGrid(n),count)
    await page.locator('.pane-page[data-count="'+count+'"] .turn-input').first().waitFor()
    assert.equal(await page.locator('.turn-input').first().evaluate(e=>getComputedStyle(e).fontSize),size+'px')
    assert.equal(await page.locator('.du-entry textarea').first().inputValue(),'未发送')
    assert.ok(await page.locator('.pane-slot').evaluateAll(items=>items.every(el=>el.scrollWidth===el.clientWidth)))
  }
  await page.evaluate(() => window.resizeGrid(1,100))
  await page.waitForFunction(() => document.querySelector('.timeline').scrollTop>100)
  assert.ok(await gap()<2)
  await timeline.evaluate(el => {el.scrollTop=100})
  await latest.waitFor()
  await page.evaluate(() => window.resizeGrid(2,120))
  await delay(180)
  assert.equal(await timeline.first().evaluate(el=>el.scrollTop),100)
  await page.evaluate(() => window.resizeGrid(9))
  await page.locator('.pane-page').nth(1).waitFor()
  await page.locator('.pane-strip').evaluate(el => { el.scrollLeft=el.clientWidth })
  const single = page.locator('.pane-page[data-count="1"]:not([inert]) .turn-input')
  await single.waitFor()
  assert.equal(await single.evaluate(el=>getComputedStyle(el).fontSize),'14px')
  await page.setViewportSize({width:480,height:820})
  await page.waitForFunction(()=>document.querySelectorAll('.pane-page').length===9)
  assert.equal(await single.evaluate(el=>getComputedStyle(el).fontSize),'14px')
  console.log('Activity window passed')
} finally { await app.close() }
