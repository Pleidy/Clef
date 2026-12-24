import assert from 'node:assert/strict'
import { occlude } from './occlude.mjs'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { _electron } from 'playwright-core'
import { LocalEngine } from '@clef/client-runtime/local'
import { ProcessRegistry } from '@clef/host/ownership'
import { dataVariable, scheme } from '@clef/product'
import { localSocketPath } from '@clef/wire'
import { launch, signingIdentity } from '../../../packages/updater/test/fixtures.ts'
import product from '../../../package.json' with { type: 'json' }

assert.equal(process.versions.node, product.engines.node)
const registry = new ProcessRegistry('desktop-shell')
const docs = process.env.CLEF_TEST_SHOTS || resolve(import.meta.dirname, '../../../docs/next/design/desktop-shell')
mkdirSync(docs, { recursive: true })
using dir = mkdtempDisposableSync('/tmp/sh-')
const home = dir.path
const project = join(home, 'Atlas')
const data = join(home, 'data')
const executablePath = createRequire(import.meta.url)('electron')
const engine = new LocalEngine(localSocketPath(data), 'mcp')
const cli = new LocalEngine(localSocketPath(data), 'cli')
let app, page, service
const errors = []
mkdirSync(project)
mkdirSync(data)
const localQuotaDir = join(home, 'Library/Application Support/Claude')
mkdirSync(localQuotaDir, { recursive:true })
writeFileSync(join(localQuotaDir, 'plan-usage-history.json'), JSON.stringify({samples:[{t:Date.now(),u:{fh:28,sd:26}}]}))
// Restore an earlier manual check without enabling online lookups during the test.
const manual = [['Claude/GPT','weekly',64.89164233],['Gemini','weekly',100],['Gemini','5h',0]]
  .map(([family,window,usedPercent])=>({routeId:'agy',family,window,usedPercent,source:'agy usage',
    updatedAt:Date.now(),resetsAt:Date.now()+3600000,remainingMs:3600000,stale:false}))
writeFileSync(join(data,'local-metrics.json'),JSON.stringify({manual}))
writeFileSync(join(home, '.bash_profile'), "PS1='Atlas  › '\n")
writeFileSync(join(home, '.zshrc'), "PROMPT='%F{green}Atlas%f  %F{cyan}›%f '\n")
copyFileSync(new URL('./shell-fixture.mjs', import.meta.url), join(home, 'test.mjs'))
symlinkSync(process.execPath, join(home, 'node'))
const report = 'A：成立。\n\n| 检查项目 | 结果 |\n| --- | --- |\n' + Array.from({length:48},(_,i)=>'| 会话 '+i+' 的发送状态与当前位置 | 已同步 |').join('\n')
const command = 'pnpm --filter @clef/desktop exec vitest run tests/gauge.test.ts tests/sessions.test.ts\npnpm version:check'
const provider = readFileSync(new URL('../../../packages/mcp/test/provider.cjs', import.meta.url), 'utf8')
  .replace('id: "m", text', 'id: "m", phase: "final_answer", text')
  .replace('command: "example"', 'command: '+JSON.stringify(command))
  .replace('if (prompt === "批准")', 'if (prompt === "批准") item({type:"agentMessage",id:"report",phase:"commentary",text:'+JSON.stringify(report)+'}); if (prompt === "批准")')
for (const driver of ['codex', 'claude']) {
  writeFileSync(join(home, driver), provider.replace('const { createInterface }', `
if (process.argv[2] === '--version') { console.log(process.argv[1].endsWith('codex') ? '0.177.3' : '2.1.330'); process.exit() }
if (process.argv[2] === 'login') { console.log('Logged in'); process.exit() }
if (process.argv[2] === 'auth') { console.log('{"loggedIn":false}'); process.exit() }
const { createInterface }`).replace('if (msg.id === 9', 'if (msg.result) record("answers", msg.id); if (msg.id === 9'), { mode: 0o700 })
}
writeFileSync(join(data, 'settings.json'), JSON.stringify({ providerKeys: {}, providerPaths: { codex: join(home, 'codex'), claude: join(home, 'claude') } }))
const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
const shell = () => page.locator('.clef-shell')
async function capture(name, win = page) {
  for (const pid of await app.evaluate(({ app }) => app.getAppMetrics().map(item => item.pid))) registry.registerDetached(pid)
  if (!process.argv.includes('--screenshots')) return
  await win.screenshot({ path: join(docs, name + '.png') })
  console.log('Captured', name)
}
async function until(test, label) {
  for (let i = 0; i < 200; i++) {
    if (await test()) return
    await pause(50)
  }
  throw new Error('Timeout: ' + label)
}
async function boot(version) {
  app = await _electron.launch({ executablePath, args: [join(home, 'test.mjs')], cwd: home,
    env: { HOME: home, TMPDIR: home, PATH: dirname(process.execPath) + ':/usr/bin:/bin', [dataVariable]: data,
      FIXTURE_VERSION: version, FIXTURE_MAIN: new URL('../out/main/index.js', import.meta.url).href } })
  registry.registerDetached(app.process().pid)
  app.on('window', win => win.on('pageerror', error => { console.error(error.message); errors.push(error.message) }))
  page = await app.firstWindow()
  // The compact onboarding layout hides provider versions on small CI displays.
  await page.setViewportSize({ width: 1440, height: 900 })
  page.setDefaultTimeout(10000)
  await page.locator('#root h1').first().waitFor()
  assert.equal(await page.evaluate(() => [typeof window.require, typeof window.process, typeof window.clef.socket,
    typeof window.clef.invoke, typeof window.clef.ipcRenderer].every(x => x === 'undefined')), true)
}
const tabs = () => page.evaluate(() => window.clef.terminal({ kind: 'list' }))
async function ownTab(index) {
  const tab = (await tabs())[index]
  assert.equal(tab.cwd, project)
  registry.registerGroup(tab.pid)
  const host = Number(execFileSync('/bin/ps', ['-p', String(tab.pid), '-o', 'ppid='], { encoding: 'utf8' }).trim())
  registry.registerDetached(host)
  return tab
}
const sendLine = async text => {
  await page.keyboard.insertText(text)
  await page.keyboard.press('Enter')
}
async function run(id, prompt, label) {
  const { result } = await engine.request({ type: 'command', operationId: id, body: {
    kind: 'dispatch', runId: id, taskId: id, execution: { routeId: 'codex', permissionMode: 'read-only' }, isolation: 'shared',
    prompt, label, projectId: project, sessionId: id,
  } })
  assert.equal(result.status, 'accepted')
  await until(async () => (await page.evaluate(() => window.clef.notices())).some(row => row.delivery.runId === id), id)
  const ids = readFileSync(join(home, 'pids'), 'utf8').trim().split(/\s+/).map(Number)
  for (const pid of new Set(ids)) registry.registerDetached(pid)
  return (await page.evaluate(() => window.clef.notices())).find(row => row.delivery.runId === id)
}
async function deepLink(url) {
  return app.evaluate(({ app }, url) => {
    let handled = false
    app.emit('open-url', { preventDefault() { handled = true } }, url)
    return handled
  }, url)
}
async function choose(file) {
  await app.evaluate((_, path) => { globalThis.fixture.selection = path }, file)
  await button('选择更新包…', shell()).click()
}
try {
  const sign = signingIdentity(home)
  const installed = await sign('Installed', product.version)
  const next = await sign('Candidate', '2.0.1')
  // Fail after promotion so the updater must restore the previous app and data.
  const broken = await sign('Broken', '2.0.1', 'writer')
  service = await launch(home, installed, registry)
  await boot(product.version)
  await shell().getByText(/0.177.3/).waitFor()
  await shell().getByText(/2.1.330/).waitFor()
  assert.equal(await page.evaluate(() => performance.getEntriesByType('resource').some(e => e.name.includes('terminal-panel'))), false)
  await button('选择项目').click()
  await shell().getByText(/注册 MCP.*可选/).waitFor()
  await capture('onboarding')
  await button('Claude').click()
  await shell().getByText(/已写入项目/).waitFor()
  assert.ok(existsSync(join(project, '.mcp.json')))
  await shell().getByRole('button', { name: /进入工作区/ }).click()
  await button('设置').click()
  await button('通用').click()
  const login = page.getByLabel('登录后启动')
  assert.equal(await login.isChecked(), false)
  await login.click()
  await page.getByLabel('全局快捷键').press('Meta+Shift+J')
  await button('保存', shell()).click()
  await shell().getByText('快捷键已保存').waitFor()
  assert.deepEqual(await app.evaluate(() => [fixture.login, ...fixture.shortcuts.keys()]), [true, 'Command+Shift+J'])
  await capture('settings')
  await button('用量与额度').click()
  const sizes = page.getByRole('slider', { name: '悬浮窗大小' })
  assert.equal(await sizes.inputValue(), '144')
  const floating = page.getByRole('checkbox', { name: '悬浮窗', exact: true })
  assert.equal(await floating.isChecked(), false)
  // This controlled checkbox updates only after the main process publishes settings.
  const [gauge] = await Promise.all([
    app.waitForEvent('window', { timeout: 10000 }),
    floating.click(),
  ])
  await until(() => floating.isChecked(), 'gauge enabled')
  const card = gauge.locator('main')
  await card.waitFor()
  const dial = gauge.locator('#dial')
  const savedSize = () => JSON.parse(readFileSync(join(data, 'local-metrics.json'), 'utf8')).settings.gaugeSize
  const checkSize = async size => {
    await until(async () => (await card.boundingBox()).width === size && savedSize() === size, 'saved gauge size ' + size)
    assert.equal(await sizes.inputValue(), String(size))
    assert.ok(await page.locator('.mt-slider').getByText(size + ' px', {exact:true}).isVisible())
    const [cpu, ram, quota] = await dial.evaluate(el => {
      const face = el.getBoundingClientRect()
      return Array.from(el.querySelectorAll('#vitals .stat'), node => {
        const box = node.getBoundingClientRect()
        return {x:box.x+box.width/2-face.x, y:box.y+box.height/2-face.y}
      })
    })
    assert.ok(cpu.x < size/4 && ram.x > 3*size/4, 'system readings flank the speed')
    assert.ok(Math.abs(cpu.y-size/2) < 1 && Math.abs(ram.y-size/2) < 1, 'readings sit on the horizontal diameter')
    assert.ok(Math.abs(quota.x-size/2) < 1 && quota.y > 3*size/4, 'quota sits at six o’clock')
  }
  const track = await sizes.boundingBox()
  const y = track.y + track.height / 2
  await page.mouse.move(track.x + track.width / 2, y)
  await page.mouse.down()
  await page.mouse.move(track.x + 2, y, {steps:10})
  await until(async () => (await card.boundingBox()).width === 64, 'live drag preview')
  assert.equal(savedSize(),144)
  assert.ok(await page.locator('.mt-slider').getByText('64 px', {exact:true}).isVisible())
  await page.mouse.up()
  await checkSize(64)
  await sizes.press('ArrowRight')
  await checkSize(65)
  await sizes.press('End')
  await checkSize(200)
  await button('重置', page.locator('.mt-slider')).click()
  await checkSize(144)
  await sizes.press('Home')
  await checkSize(64)
  assert.equal(await gauge.locator('#expand').count(),0)
  for (const id of ['cpu','memory','left']) assert.ok(await dial.locator('#'+id).isVisible())
  const position = () => gauge.evaluate(() => [window.screenX, window.screenY])
  const beforeDrag = await position()
  const face = await dial.boundingBox()
  const cx = face.x + face.width/2, cy = face.y + face.height/2
  await gauge.mouse.move(cx,cy)
  await gauge.mouse.down()
  await gauge.mouse.move(cx-18,cy-15)
  await gauge.mouse.up()
  await until(async () => (await position())[0] < beforeDrag[0], 'drag the gauge')
  assert.equal(await dial.getAttribute('aria-expanded'),'false')
  const anchored = await position()
  const [details] = await Promise.all([app.waitForEvent('window'),dial.locator('#cpu').click()])
  await details.locator('#details').waitFor()
  assert.ok(await details.locator('#detailCPU').isVisible())
  assert.equal(await details.locator('#modes').isVisible(),false)
  assert.equal((await dial.boundingBox()).width,64)
  assert.equal((await card.boundingBox()).height,64)
  assert.deepEqual(await position(),anchored)
  assert.deepEqual(await gauge.evaluate(()=>[innerWidth,innerHeight]),[88,88])
  await button('收起详情', gauge).click()
  await until(()=>details.isClosed(),'independent panel closes')
  const [reopened] = await Promise.all([app.waitForEvent('window'),dial.press('Enter')])
  await reopened.locator('#details').waitFor()
  await dial.press('Escape')
  await until(()=>reopened.isClosed(),'Esc closes details')
  await button('关闭悬浮窗', gauge).click()
  await until(() => gauge.isClosed(), 'gauge closes')
  await until(async () => !(await page.evaluate(async () => (await window.clef.metrics()).settings.floating)), 'gauge disabled')
  await button('关闭设置').click()

  await button('终端').click()
  await page.locator('.xterm-screen canvas').first().waitFor()
  assert.equal(await page.locator('.terminal-page h1').count(), 0)
  const canvas = await page.locator('.xterm-screen canvas').first().elementHandle()
  await occlude(page)
  assert.ok(await canvas.evaluate(el => el.isConnected), 'terminal renderer survives occlusion')
  const first = await ownTab(0)
  const terminalHead = page.locator('.ts-head')
  const terminalTabs = terminalHead.getByRole('tab')
  const tabInfo = await terminalTabs.first().getAttribute('title')
  assert.ok(tabInfo.includes('PID ' + first.pid) && tabInfo.includes(' × '))
  await page.evaluate(() => {
    window.trace = []
    window.clef.onTerminal(event => { if (event.kind === 'output') window.trace.push(atob(event.data)) })
  })
  const output = () => page.evaluate(() => window.trace.join(''))
  await sendLine("printf '\\033[2J\\033[H'")
  await sendLine('printf "ready\\n"; stty size')
  await until(async () => {
    const [{ cols, rows }] = await tabs()
    return (await output()).includes(rows + ' ' + cols)
  }, 'initial dimensions')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(990, 710))
  await page.setViewportSize({ width: 990, height: 710 })
  await until(async () => (await tabs())[0].cols !== first.cols, 'resize')
  assert.ok(await canvas.evaluate(el => el.isConnected), 'compact layout keeps the same terminal renderer')
  const [changed] = await tabs()
  await sendLine('stty size')
  await until(async () => (await output()).includes(changed.rows + ' ' + changed.cols), 'resized dimensions')
  const name = terminalTabs.first().locator('.ts-name')
  await sendLine("printf '\\033[?1049h\\033]2;Editor\\007'")
  await until(async () => await name.textContent() === 'Editor', 'program title')
  await sendLine("printf '\\033[?1049l'")
  await until(async () => await name.textContent() === first.shell, 'shell title after alternate screen')
  await button('新建终端', terminalHead).click()
  await terminalTabs.nth(1).waitFor()
  const second = await ownTab(1)
  await page.evaluate(id => window.clef.terminal({ kind: 'input', id, data: 'printf "background-ok\\n"\r' }), first.id)
  await pause(150)
  assert.ok(!(await output()).includes('background-ok'))
  await terminalTabs.first().click()
  await until(async () => (await output()).includes('background-ok'), 'replay')
  await sendLine('printf "Workspace ready\\n"; pwd')
  await until(async () => (await output()).includes(project), 'cwd')
  await capture('terminal')
  await button('关闭终端 2', terminalHead).click()
  await until(async () => (await tabs()).length === 1, 'pty exit')
  assert.throws(() => process.kill(second.pid, 0), { code: 'ESRCH' })

  await run('compile', '批准', '构建项目并核对启动窗口尺寸、悬浮窗和实时会话页在不同分辨率下的布局以及长对话翻页后能否继续跟随最新输出')
  const literal = '<img src=x onerror=alert(1)>'
  const question = await run('branch', '提问', literal)
  const [liveDial] = await Promise.all([app.waitForEvent('window'),
    page.evaluate(()=>window.clef.metrics({action:'toggle',key:'floating',value:true}))])
  const [brief] = await Promise.all([app.waitForEvent('window'),liveDial.locator('#dial').press('Enter')])
  await brief.locator('.title').filter({hasText:literal}).waitFor()
  assert.equal(await brief.locator('#sessions img').count(),0)
  const compile = brief.locator('article').filter({hasText:'构建项目'})
  await compile.locator('.short').filter({hasText:command}).waitFor()
  assert.ok(await compile.evaluate(row=>{
    const title=row.querySelector('.title'), progress=row.querySelector('.short'), phase=row.querySelector('.phase')
    return progress.clientWidth>=progress.parentElement.clientWidth*.32 && phase.scrollWidth===phase.clientWidth &&
      [title,progress].every(el=>el.scrollWidth>el.clientWidth && getComputedStyle(el).textOverflow==='ellipsis')
  }))
  await button('详细',brief).click()
  await compile.locator('.note div').filter({hasText:command}).waitFor()
  const body=compile.locator('.body')
  await body.locator('.answer').filter({hasText:'会话 47'}).waitFor()
  const bottom=()=>body.evaluate(el=>el.scrollHeight>el.clientHeight && el.scrollHeight-el.scrollTop-el.clientHeight<4)
  await until(bottom,'following the report')
  await body.evaluate(el=>el.style.width='190px')
  await until(bottom,'follow after reflow')
  assert.ok(await compile.locator('.note div').evaluate(el=>el.clientHeight<=2*parseFloat(getComputedStyle(el).lineHeight)+1))
  await body.evaluate(el=>el.scrollTop=36)
  await until(()=>body.evaluate(el=>el.hasAttribute('data-paused')),'scroll up to pause')
  await body.evaluate(el=>el.style.width='240px')
  await body.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
  assert.equal(await body.evaluate(el=>el.scrollTop),36)
  await body.evaluate(el=>el.scrollTop=el.scrollHeight)
  await until(()=>body.evaluate(el=>!el.hasAttribute('data-paused')),'resume at bottom')
  await body.evaluate(el=>el.style.width='')
  await until(bottom,'continue following')
  await brief.keyboard.down('Escape')
  await until(()=>brief.isClosed(),'panel closes on Escape')
  await liveDial.keyboard.up('Escape')
  const [detail] = await Promise.all([app.waitForEvent('window'),liveDial.locator('#dial').press('Enter')])
  await detail.locator('.detailed .title').filter({hasText:literal}).click()
  await until(()=>detail.isClosed(),'opens selected session')
  await button('关闭悬浮窗',liveDial).click()
  await until(()=>liveDial.isClosed(),'close live gauge')
  assert.equal(await deepLink('other://session/compile'), false)
  assert.equal(await deepLink(scheme + '://session/compile'), true)
  await page.locator('.crumbs').getByText('构建项目').waitFor()
  await page.locator('.decision').waitFor()
  await page.reload()
  await page.locator('.crumbs').getByText('构建项目').waitFor()
  await page.locator('.decision').waitFor()
  assert.equal(await deepLink(scheme + '://decision/' + question.delivery.resultId), true)
  await page.locator('.home-question').getByText('保留分支？', { exact: true }).waitFor()
  await capture('notifications')
  const answer = page.locator('.home-question .custom-reply')
  const switchTabs = async () => {
    await page.locator('.rail-nav').getByRole('button', { name: /^(总览|Overview)$/ }).click()
    await page.locator('.home-overview .work-request[data-kind=question]').waitFor()
    await page.locator('.top-needs').click()
    await answer.waitFor()
  }
  await answer.fill('先检查这个分支')
  await switchTabs()
  assert.equal(await answer.inputValue(), '先检查这个分支')
  const otherOption = page.locator('.home-question input[type=radio]').last()
  await otherOption.check()
  await switchTabs()
  assert.ok(await otherOption.isChecked())
  assert.equal(await answer.inputValue(), '')
  const menu = app.waitForEvent('window')
  await app.evaluate(() => { fixture.tray.emit('click') })
  const tray = await menu
  await tray.locator('.sh-tray').waitFor()
  await tray.locator('.sh-metrics b').filter({ hasText: '2' }).first().waitFor({ timeout: 3000 })
  await tray.locator('.mt-head').waitFor()
  assert.equal(await tray.evaluate(async()=> (await window.clef.metrics()).settings.manual),false)
  const menuStats = await tray.evaluate(()=>window.clef.metrics())
  assert.equal(Object.keys(menuStats.settings.sources).length,23)
  assert.equal(menuStats.settings.memory,true)
  assert.ok(menuStats.memory>0 && menuStats.memory<=100)
  const agy = tray.getByRole('group',{name:'Antigravity',exact:true})
  await agy.waitFor()
  assert.equal(await agy.locator('.mt-platform-name').count(),1)
  assert.equal(await agy.locator('.mt-family').count(),2)
  assert.equal(await agy.locator('.mt-quota').count(),3)
  assert.match(await agy.locator('.mt-family').filter({hasText:'Claude/GPT'}).innerText(),/35\.1%/)
  const gemini = agy.locator('.mt-family').filter({hasText:'Gemini'})
  const weekly = gemini.getByRole('button',{name:/周额度/})
  const fiveHour = gemini.getByRole('button',{name:/5h/})
  assert.match(await weekly.innerText(),/\b0%/)
  assert.match(await fiveHour.innerText(),/100%/)
  assert.equal((await weekly.boundingBox()).y,(await fiveHour.boundingBox()).y)
  await weekly.click()
  await agy.locator('.mt-quota[aria-pressed=true]').waitFor()
  assert.equal((await tray.evaluate(()=>window.clef.metrics())).settings.pin,JSON.stringify(['agy','Gemini','weekly']))
  await fiveHour.click()
  await gemini.locator('.mt-quota[aria-pressed=true]').filter({hasText:'100%'}).waitFor()
  assert.equal((await tray.evaluate(()=>window.clef.metrics())).settings.pin,JSON.stringify(['agy','Gemini','5h']))
  const pin=tray.getByRole('group',{name:'Claude Desktop',exact:true}).getByRole('button',{name:/5h/})
  await pin.click()
  await tray.locator('.mt-quota[aria-pressed=true]').filter({hasText:'72%'}).waitFor()
  assert.equal(await tray.locator('.mt-quota[aria-pressed=true]').count(),1)
  assert.equal((await tray.evaluate(()=>window.clef.metrics())).settings.pin,JSON.stringify(['Claude Desktop','Claude Desktop','5h']))
  assert.match(await pin.innerText(),/72%/)
  await pin.click()
  await tray.locator('.mt-quota[aria-pressed=true]').waitFor({state:'detached'})
  assert.equal((await tray.evaluate(()=>window.clef.metrics())).settings.pin,'')
  await tray.evaluate(()=>window.clef.metrics({action:'toggle',key:'running',value:true}))
  await capture('tray-menu', tray)
  assert.equal(await tray.locator('.sh-tray-inner > button').count(),0)
  assert.deepEqual(await tray.locator('.sh-tray-inner > footer:last-child button').allTextContents(),['设置'])
  assert.ok(await tray.locator('.mt-sys').evaluate(el=>el.getBoundingClientRect().bottom <= document.querySelector('.sh-metrics').getBoundingClientRect().top))
  await tray.locator('.sh-metrics button').filter({ hasText: '需要你' }).click()
  await until(() => app.evaluate(() => fixture.notifications.length === 2), 'native notifications')
  await app.evaluate(() => {
    fixture.notifications.find(n => n.hasReply).emit('reply', { reply: '保留' })
    fixture.notifications.find(n => n.actions.length).emit('action', { actionIndex: 1 })
  })
  await page.locator('.home-inbox .home-calm').waitFor()
  assert.equal(await page.locator('.top-needs [data-needs], .home-inbox .home-card').count(), 0)
  await until(async () => {
    const notices = await page.evaluate(() => window.clef.notices())
    return ['已批准', '保留分支'].every(text => notices.some(n => !n.decision && n.delivery.summary === text))
  }, 'completed replies stay available in notifications')
  const stale = await cli.request({ type: 'command', operationId: 'late', body: { kind: 'answer',
    sessionId: 'branch', decision: question.delivery.payload.decision, answer: { kind: 'reply', text: '放弃' } } })
  assert.equal(stale.result.status, 'alreadyDecided')
  assert.deepEqual(readFileSync(join(home, 'answers'), 'utf8').trim().split('\n').sort(), ['8', '9'])

  const other = await run('other', '提问', '检查变更')
  await until(() => app.evaluate(() => fixture.notifications.filter(n => n.hasReply).length === 2), 'competing reply')
  const taken = await cli.request({ type: 'command', operationId: 'from-cli', body: { kind: 'answer',
    sessionId: 'other', decision: other.delivery.payload.decision, answer: { kind: 'reply', text: '保留' } } })
  assert.equal(taken.result.status, 'accepted')
  await until(() => app.evaluate(() => fixture.notifications.filter(n => n.hasReply).every(n => n.dismissed)), 'native dismiss')
  await app.evaluate(() => { fixture.notifications.filter(n => n.hasReply).at(-1).emit('reply', { reply: '保留' }) })
  const active = await run('active', '提问', '待答复')
  const updatedMenu = app.waitForEvent('window')
  await app.evaluate(() => { fixture.tray.emit('click') })
  const updatedTray = await updatedMenu
  await updatedTray.locator('.sh-metrics button').filter({ hasText: '需要你' }).locator('b').filter({ hasText: /^1$/ }).waitFor({ timeout: 3000 })
  await updatedTray.evaluate(()=>window.clef.metrics({action:'toggle',key:'enabled',value:false}))
  await updatedTray.locator('.mt-head').waitFor({state:'hidden'})
  await updatedTray.close()
  await page.close()
  assert.equal(await app.evaluate(() => fixture.tray.getTitle()), '')
  await app.close()
  app = undefined
  assert.equal((await engine.request({ type: 'receipt.get', operationId: 'active' })).result.status, 'accepted')
  process.kill(first.pid, 0)
  await boot(product.version)
  await until(async () => (await page.evaluate(() => window.clef.notices())).some(n => n.delivery.runId === 'active'), 'resume')
  assert.equal((await tabs())[0].pid, first.pid)
  await cli.request({ type: 'command', operationId: 'after-quit', body: { kind: 'answer',
    sessionId: 'active', decision: active.delivery.payload.decision, answer: { kind: 'reply', text: '保留' } } })
  await until(async () => (await page.evaluate(() => window.clef.notices())).some(n => n.delivery.runId === 'active' && !n.decision), 'continued')
  await button('设置').click()
  await button('更新').click()
  await shell().locator('.update-engine .pref-row').filter({ hasText: /可见任务\s*4/ }).waitFor()
  await choose(broken)
  await shell().getByRole('status').filter({ hasText: '试运行失败，已恢复旧版本和原有数据。' }).waitFor({ timeout: 25000 })
  assert.equal((await tabs())[0].pid, first.pid)
  await capture('rollback')
  const exit = once(app.process(), 'exit')
  await choose(next)
  await Promise.race([exit, pause(25000, undefined, { ref: false }).then(() => { throw new Error('Update did not restart') })])
  app = undefined
  assert.ok(existsSync(join(home, 'relaunch')))
  await boot('2.0.1')
  await shell().getByText(/更新成功/).waitFor()
  await shell().locator('.update-engine').filter({ hasText: /Clef Engine\s*2.0.1.*可见任务\s*4/ }).waitFor()
  await capture('updates')
  assert.equal((await tabs())[0].pid, first.pid)
  assert.equal((await engine.request({ type: 'receipt.get', operationId: 'active' })).result.status, 'accepted')
  await page.evaluate(id => window.clef.terminal({ kind: 'close', id }), first.id)
  assert.throws(() => process.kill(first.pid, 0), { code: 'ESRCH' })
  assert.deepEqual(errors, [])
} finally {
  await app?.close().catch(() => {})
  await service?.close()
  // After a handoff the original host exits on its own 15-second idle timer.
  for (let i = 0; i < 33 && registry.sample().residualProcesses; i++) await pause(500)
  const report = registry.sample()
  console.log(JSON.stringify(report))
  if (report.residualProcesses) await registry.cleanup()
  assert.deepEqual([report.residualProcesses, report.unknown], [0, []])
}
