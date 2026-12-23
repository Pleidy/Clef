import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import electron from 'electron'
import { _electron } from 'playwright-core'
import { build } from 'vite'

using tmp = mkdtempDisposableSync('/tmp/clef-conversation-')
const home = tmp.path
await build({ configFile:false, base:'./', logLevel:'error', build:{ outDir:home, cssCodeSplit:false,
  rolldownOptions:{input:resolve('tests/conversation-window.jsx'),output:{entryFileNames:'session.js',assetFileNames:'[name][extname]'}}} })
writeFileSync(join(home,'index.html'),`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="style.css">
<div class="app-shell folded"><header class="top"><nav class="crumbs"><b>改进目录搜索</b></nav><div id="chat-origin"></div>
<span class="stretch"></span><div id="chat-actions"></div></header><div id="root" class="shell-page"></div></div><script>window.clef={}</script><script type="module" src="session.js"></script></html>`)
writeFileSync(join(home,'main.mjs'),`import {app,BrowserWindow} from 'electron'
app.setActivationPolicy('prohibited')
app.whenReady().then(() => {
  const win = new BrowserWindow({width:1180,height:840,show:false,focusable:false,webPreferences:{backgroundThrottling:false}})
  win.loadURL(new URL('index.html', import.meta.url).href)
})`)
const app = await _electron.launch({ executablePath:electron, args:[resolve('tests/shell-fixture.mjs'),'--use-mock-keychain'],
  cwd:home, env:{HOME:home,TMPDIR:home,CLEF_DATA_DIR:home,FIXTURE_MAIN:pathToFileURL(join(home,'main.mjs')).href} })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(5000)
  page.on('pageerror', e => console.error(e.message))
  await page.waitForFunction(() => !!window.bench)
  console.log(await page.evaluate(async () => {
    const frame = () => new Promise(r=>requestAnimationFrame(r))
    const start=performance.now()
    window.bench()
    while(!document.body.innerText.includes('499 组文件已检查')) {
      if (performance.now()-start>5000) throw Error('Missing final reply')
      await frame()
    }
    await frame()
    const list=document.querySelector('.timeline')
    const opened=performance.now()
    for(let i=0;i<60;i++){list.scrollTop=(1-i/59)*list.scrollHeight;await frame()}
    return {open:opened-start,scroll60:performance.now()-opened}
  }))
  const questions = page.locator('.question-index')
  await questions.locator('summary').click()
  assert.equal(await questions.locator('button').count(), 500)
  await questions.locator('button').nth(18).click()
  const prompt = page.locator('.timeline').getByText('检查第 18 组文件', {exact:true})
  await prompt.waitFor()
  await delay(200)
  assert.equal(await prompt.locator('xpath=ancestor::*[@data-index][1]').locator('.round-summary').getAttribute('aria-expanded'), 'true')
  await page.keyboard.press('Meta+f')
  await page.locator('.find-bar input').fill('499 组文件')
  await page.getByText('1 / 2', {exact:true}).waitFor()
  await page.keyboard.press('Enter')
  await page.getByText('2 / 2', {exact:true}).waitFor()
  await page.keyboard.press('Shift+Enter')
  await page.getByText('1 / 2', {exact:true}).waitFor()
  await page.keyboard.press('Escape')
  await prompt.waitFor()
  const show = async (name, selector) => {
    await page.evaluate(name=>window.show(name),name)
    await page.locator(selector).first().waitFor()
    await delay(180)
  }
  const capture = async name => {
    if (!process.env.CLEF_TEST_SHOTS) return
    for (const colorScheme of ['light','dark']) {
      await page.emulateMedia({ colorScheme, reducedMotion:'reduce' })
      await page.mouse.move(1,1)
      await delay(120)
      await page.screenshot({path:join(process.env.CLEF_TEST_SHOTS,name+'-'+colorScheme+'.png')})
    }
  }
  const toggle = async row => {
    const top = (await row.boundingBox()).y
    await row.click()
    await delay(170)
    assert.ok(Math.abs(top-(await row.boundingBox()).y)<2,'anchor moved')
  }
  await show('running','.dispatch-list')
  assert.match(await page.locator('.running-line').innerText(), /正在运行 pnpm test search/)
  assert.match(await page.locator('.chat-actions > summary').last().innerText(), /正在运行 pnpm test search/)
  assert.doesNotMatch(await page.locator('.chat-actions[data-error=true] summary').innerText(), /1 项失败/)
  const stopped = page.locator('.chat-actions[data-stopped=true] > summary')
  assert.match(await stopped.innerText(), /已中断/)
  assert.equal(await stopped.getAttribute('title'),'没有返回结果')
  await capture('running')
  const thought = page.locator('.thought > summary')
  await toggle(thought)
  await toggle(thought)
  await page.locator('.dispatch-list button').first().click()
  await page.locator('h2').waitFor()
  assert.equal(await page.evaluate(()=>window.route.sessionId),'child-0')
  await show('ended','.ext-changes')
  await capture('ended')
  const round = page.locator('.round-summary').last()
  assert.equal(await round.getAttribute('aria-expanded'),'false')
  await toggle(round)
  await thought.waitFor()
  await toggle(round)
  await show('panel','.agent-tree button')
  const waiting = page.locator('.phase-waiting')
  const entry = waiting.locator('.child-line > button')
  assert.match(await entry.getAttribute('title'), /等待确认刷新范围[\s\S]*GPT-5.4 · high/)
  assert.match(await entry.locator('.child-summary').innerText(), /^等待确认刷新范围/)
  assert.equal(await waiting.locator('h3 span').innerText(),'1')
  await capture('panel')
  await waiting.getByRole('button',{name:'已了解'}).click()
  await waiting.locator('[data-noted=true]').waitFor()
  assert.equal(await waiting.locator('.note-action button').count(),0)
  assert.equal(await waiting.locator('h3 span').innerText(),'0')
  assert.ok(await entry.evaluate(el=>Number(getComputedStyle(el).opacity)<1))
  await capture('noted')
  await page.locator('.agent-tree button').filter({hasText:'路径匹配'}).first().click()
  await page.locator('footer.agent-brief').waitFor()
  await page.locator('.agent-path b').getByText('路径匹配').waitFor()
  assert.match(await page.locator('.chat-actions > summary').last().innerText(),/正在运行 pnpm test search/)
  assert.equal(await page.locator('.agent-tree button').filter({hasText:'旧版记录'}).locator('span').innerText(),'没有留下记录')
  await capture('agent')
  await page.locator('.agent-tree button').filter({hasText:'旧版记录'}).click()
  await page.locator('.external-empty').getByText('没有留下记录').waitFor()
  assert.doesNotMatch(await page.locator('.session-column').innerText(), /0 项操作/)
  await page.locator('footer button').click()
  await page.locator('h2').waitFor()
  await show('missing','.ext-overview .child-line')
  assert.equal(await page.locator('.right-panel').count(),0)
  await page.getByText('派出的任务',{exact:true}).waitFor()
  await page.getByText(/Claude 默认只保留约 30 天/).waitFor()
  assert.match(await page.locator('.ext-counts').innerText(), /待处理 0/)
  await page.getByText('重新检查').click()
  await capture('missing')
  await show('empty','.history-notice')
  await page.getByText(/这个会话还没有对话/).waitFor()
  await capture('empty')
  await show('copy','.clear-line')
  await page.getByText(/原对话已被清理/).waitFor()
  await capture('copy')
  await show('error','.page-error')
  assert.equal(await page.evaluate(()=>window.logged),'Error')
  await capture('error')
  await page.evaluate(()=>{window.crash=false})
  await page.getByText('重试',{exact:true}).click()
  await page.getByText('恢复成功').waitFor()
  await show('panel','.agent-tree button')
  await show('error','.page-error')
  await page.getByText('返回总览').click()
  await page.locator('.dispatch-list').waitFor()
  console.log('conversation window passed')
} finally {await app.close()}
