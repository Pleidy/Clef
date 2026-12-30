// Exercise the packaged renderer, native history reader and real writer ownership
// with a temporary home, a local protocol replay and no provider credentials.
import assert from 'node:assert/strict'
import { occlude } from './occlude.mjs'
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, closeSync, mkdirSync, mkdtempDisposableSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron } from 'playwright-core'
import electron from 'electron'
import { LocalEngine } from '@clef/client-runtime/local'
import { supervise } from '@clef/updater'
import { taskLabel } from '@clef/wire'
import { chart } from '../../../packages/desktop-ui/preview/fixtures.ts'

using dir = mkdtempDisposableSync('/tmp/clef-external-')
const home = dir.path
const data = join(home, 'data')
const project = join(home, 'Clef')
const driver = join(home, 'codex')
const root = join(home, '.codex')
const fakeAgy = join(home,'.local/bin/agy')
const queryLog = join(home,'manual-quota-queries')
mkdirSync(dirname(fakeAgy),{recursive:true})
writeFileSync(fakeAgy,`#!/bin/sh
case "$1" in
  --version) echo "1.2.3" ;;
  usage) echo checked >>"${queryLog}"; printf 'Gemini Models\\tweekly\\t81%%\\t\\n' ;;
esac
`,{mode:0o700})
const record = join(root, 'sessions/history.jsonl')
const lock = join(root, 'thread-writer-locks/external.lock')
const env = { HOME:home, TMPDIR:home, CLEF_DATA_DIR:data, CODEX_HOME:root, CLAUDE_CONFIG_DIR:join(home,'.claude'),
  PATH:[dirname(process.execPath), '/usr/bin','/bin'].join(':'), GIT_CONFIG_GLOBAL:'/dev/null' }
Object.assign(process.env, env)
for (const folder of [project, data, dirname(record), dirname(lock)]) mkdirSync(folder, {recursive:true})
for (const args of [['init','-q'], ['-c','user.name=Test','-c','user.email=test@localhost','commit','--allow-empty','-qm','fixture']])
  execFileSync('git',args,{cwd:project})
writeFileSync(join(project, 'review.md'), '![diagram](diagram.svg)\n\n[Preview](file://' + project + '/index.html)\n\n[Code](file://' + project + '/app.js#L12)\n\n[Chart](file://' + project + '/diagram.svg)')
writeFileSync(join(project, 'diagram.svg'), decodeURIComponent(chart('#60baff',0).split(',')[1]).replace('viewBox','width="360" height="198" viewBox'))
writeFileSync(join(project, 'index.html'), '<body><script src="app.js"></script></body>')
writeFileSync(join(project, 'app.js'), '\n'.repeat(11) + 'document.body.textContent = typeof window.clef')
writeFileSync(record, [
  { type:'session_meta',payload:{id:'external',cwd:project,source:'cli'} },
  { type:'response_item',payload:{role:'user',content:'检查旧版文件'} },
  { type:'response_item',payload:{role:'assistant',phase:'commentary',content:'先核对工作区。'} },
  { type:'response_item',payload:{type:'function_call',name:'exec_command',call_id:'status',arguments:{cmd:'git status --short'}} },
  { type:'response_item',payload:{type:'function_call_output',call_id:'status',output:'M review.md'} },
  { type:'response_item',payload:{role:'assistant',content:'正在检查旧版目录。\n\n[文档](file://' + project + '/review.md)'} }
].map(item => JSON.stringify(item)).join('\n') + '\n')
const tape = readFileSync(resolve('../../packages/providers/test/fixtures/codex.json'),'utf8')
writeFileSync(driver, `#!${process.execPath}
const {createInterface} = require('node:readline')
const {appendFileSync} = require('node:fs')
const tape = ${tape}
let thread = 'child-' + process.pid
const send = obj => console.log(JSON.stringify(obj).replaceAll('"s1"',JSON.stringify(thread)))
createInterface({input:process.stdin}).on('line', line => {
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') tape.init.forEach(send)
  if (msg.method === 'thread/resume' || msg.method === 'thread/start') {
    if (msg.method === 'thread/resume') thread = msg.params.threadId
    send({id:msg.id,result:{thread:{id:thread,turns:[]}}})
  }
  if (msg.method !== 'turn/start') return
  const prompt = msg.params.input[0].text
  if (thread === 'external') {
    for (const [role,content] of [['user',prompt],['assistant','收到外部消息']])
      appendFileSync(${JSON.stringify(record)},JSON.stringify({type:'response_item',payload:{role,content}})+'\\n')
  }
  tape.reply.slice(2,4).forEach(send)
  if (prompt === '保持运行') return
  if (prompt === '原生代理测试') {
    send({method:'item/completed',params:{threadId:thread,turnId:'t1',item:{type:'subAgentActivity',
      id:'child-thread',agentThreadId:'native-1',agentPath:'/root/my-relay',kind:'completed',startedAtMs:10,completedAtMs:4010}}})
  }
  tape.reply.slice(4).forEach(send)
})
`, {mode:0o700})
writeFileSync(join(data,'settings.json'), JSON.stringify({onboarded:true, providerPaths:{codex:driver,agy:fakeAgy}}))
const service = await supervise(data,resolve('node_modules/@clef/engine/dist/index.js'))
const cli = new LocalEngine(service.path, 'cli')
let app, page, fd
try {
  for (const [i, title] of ['确认目录','保持运行','原生代理测试'].entries()) {
    const {result} = await cli.request({type:'command',operationId:'dispatch-'+i,body:{kind:'dispatch',
      taskId:'task-'+i, runId:'run-'+i, label: i === 2 ? title : taskLabel({title,master_session_id:'external',master_title:'清理旧版文件'}),
      isolation:'shared',projectId:project,execution:{routeId:'codex',model:'gpt-6.3-astra',effort:'low'}, prompt:title}})
    assert.equal(result.status,'accepted',result.reason)
  }
  fd = openSync(lock,'w')
  app = await _electron.launch({executablePath:electron, args:[resolve('tests/shell-fixture.mjs'),'--use-mock-keychain'],cwd:home,
    env:{...env,FIXTURE_VERSION:'1.0.0',FIXTURE_MAIN:new URL('../out/main/index.js', import.meta.url).href}})
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1440, height: 900 })
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  page.setDefaultTimeout(11000)
  if (existsSync('src/extensions/usage')) {
    await page.waitForFunction(async()=>(await window.clef?.extensions())?.usage.phase==='running')
    await page.evaluate(async()=>{
      await window.clef.providerAdmin({kind:'inspect',driver:'agy'})
      await window.clef.providerAdmin({kind:'usage'})
      await window.clef.extension('usage',{action:'reload'})
      await window.clef.extension('usage',{action:'quota'})
    })
    assert.equal(readFileSync(join(data,'settings.json'),'utf8').includes(fakeAgy),true)
    assert.equal(existsSync(queryLog),false)
    const windows=await page.evaluate(async()=>{
      await window.clef.extension('usage',{action:'toggle',key:'manual',value:true})
      await Promise.all([window.clef.extension('usage',{action:'quota'}),window.clef.extension('usage',{action:'quota'})])
      return (await window.clef.extension('usage',{action:'toggle',key:'manual',value:false})).quotas
    })
    assert.equal(readFileSync(queryLog,'utf8'),'checked\n')
    assert.equal(windows.find(q=>q.routeId==='agy').usedPercent,19)
  }
  const origin = page.locator('.rail-chat[data-external=true]')
  const textbox = page.locator('.external-entry textarea')
  const button = name => page.getByRole('button',{name,exact:true})
  const enabled = () => page.locator('.external-entry textarea:enabled').waitFor()
  const capture = name => process.env.CLEF_TEST_SHOTS && page.screenshot({path:join(process.env.CLEF_TEST_SHOTS,name+'.png')})
  const work=page.locator('.work-active')
  await work.getByText('保持运行',{exact:true}).waitFor()
  // Idle external masters stay in the sidebar until a native turn starts.
  const taskEvent = type => appendFileSync(record, JSON.stringify({type:'event_msg',payload:{type}})+'\n')
  taskEvent('task_started')
  await work.getByText('清理旧版文件',{exact:true}).waitFor()
  assert.equal(await work.locator('.work-run').count(),2)
  assert.match(await page.locator('.stage-status').innerText(),/2 个任务进行中/)
  await work.getByRole('button',{name:'实时会话'}).first().click()
  const parent=page.locator('.pane.external-chat')
  await parent.getByText('正在检查旧版目录。',{exact:false}).waitFor()
  assert.equal(await parent.locator('textarea,.right-panel,.stop-task').count(),0)
  await parent.locator('.pane-focus').getByText('思考中').waitFor()
  assert.equal(await parent.locator('.external-status,.running-line').count(),0)
  assert.equal(await parent.locator('.pane-model').innerText(),'Codex')
  assert.equal(await page.locator('.pane-heading b').first().innerText(),'清理旧版文件')
  const paragraphGap = root => root.locator('.du-md > p + p').evaluate(p =>
    p.getBoundingClientRect().top - p.previousElementSibling.getBoundingClientRect().bottom)
  const paneGap = await paragraphGap(parent)
  await parent.getByRole('button',{name:'打开会话'}).click()
  taskEvent('task_complete')
  const reply = page.locator('.external-chat .turn-response')
  await reply.getByText('正在检查旧版目录。').waitFor()
  assert.equal(paneGap, await paragraphGap(reply))
  await page.locator('.external-chat .timeline .running-line',{hasText:'等待子会话'}).waitFor()
  assert.equal(await page.locator('.external-status').count(),0)
  await reply.locator('.round-summary[aria-expanded=false]').click()
  await reply.getByText('先核对工作区。').waitFor()
  await reply.locator('.segment-summary[aria-expanded=false]', {hasText:'已运行 1 个命令'}).click()
  await reply.locator('.step-row', {hasText:'git status --short'}).click()
  await reply.locator('.op-detail', {hasText:'M review.md'}).waitFor()
  await reply.locator('.round-summary[aria-expanded=true]').click()
  assert.equal(await reply.locator('.segment-summary,.step-row').count(), 0)
  await enabled()
  await button('排队').waitFor()
  await button('分叉成新会话').waitFor()
  assert.equal(await button('发送').count(),0)
  assert.equal(await page.locator('.rail-chat').count(),2)
  assert.equal(await origin.evaluate(el=>getComputedStyle(el,'::before').height),'13px')
  const expanded = page.locator('.phase-completed h3 button[aria-expanded=true]')
  const completedChild = page.locator('.phase-completed .child-line > button[title*="8,088 tokens"]')
  const completed = page.locator('.phase-completed h3 button[aria-expanded=false]')
  await expanded.waitFor()
  await completedChild.waitFor()
  await expanded.click()
  await completed.waitFor()
  await page.locator('.phase-running .child-line').getByText('保持运行').waitFor()
  assert.deepEqual(await page.locator('.child-group h3').allTextContents(),['进行中 1','已完成 1'])
  assert.equal(await page.locator('.phase-completed .child-line, .timeline .children-link').count(),0)
  assert.equal(await page.locator('.timeline').getByText('查看全部').count(),0)
  assert.equal(await completed.evaluate(el=>getComputedStyle(el).fontWeight),'400')
  await capture('external-locked')
  await textbox.fill('保留未发文本')
  await textbox.evaluate(el => el.setSelectionRange(1, 3))
  const response = await page.locator('.external-chat .turn-response').first().elementHandle()
  await occlude(page)
  await page.waitForFunction(() => document.querySelector('.external-entry')?.ariaBusy === 'false')
  assert.ok(await response.evaluate(el => el.isConnected))
  assert.deepEqual(await textbox.evaluate(el => [el.value, el.selectionStart, el.selectionEnd, el === document.activeElement]),
    ['保留未发文本', 1, 3, true])
  await textbox.fill('')
  await page.locator('.turn-response .du-file', { hasText:'文档' }).click()
  await page.locator('.viewer-inline').evaluate(img => img.decode())
  await page.locator('.viewer-markdown .du-file', { hasText:'Preview' }).click()
  const frame = page.locator('.file-viewer iframe')
  assert.equal(await frame.getAttribute('sandbox'), 'allow-scripts')
  await frame.contentFrame().getByText('undefined').waitFor()
  await page.locator('.viewer-tools').getByText('源码').click()
  await page.locator('.file-viewer .preview').waitFor()
  await page.locator('.viewer-tabs').getByText('review.md').click()
  await page.locator('.viewer-tabs').getByText('index.html').click()
  await page.locator('.file-viewer .preview').waitFor()
  await page.locator('.viewer-tabs').getByText('review.md').click()
  await page.locator('.viewer-markdown .du-file', { hasText:'Code' }).click()
  await page.locator('.file-viewer [data-active=true] i', { hasText:'12' }).waitFor()
  assert.equal(await page.locator('.viewer-tabs span').count(), 3)
  await page.locator('.viewer-tabs').getByText('review.md').click()
  await page.locator('.viewer-markdown .du-file', { hasText:'Chart' }).click()
  const photo = page.locator('.viewer-image img')
  const zoom = page.locator('.viewer-tools select')
  await photo.evaluate(img => img.decode())
  const cdp = await page.context().newCDPSession(page)
  const metrics = { ...page.viewportSize(), mobile:false, deviceScaleFactor:await page.evaluate(() => devicePixelRatio) }
  await cdp.send('Emulation.setDeviceMetricsOverride', { ...metrics, deviceScaleFactor:0 })
  const fit = await photo.boundingBox()
  const width = await photo.evaluate(img => img.parentElement.clientWidth - 36)
  await cdp.send('Input.synthesizePinchGesture', {
    x:fit.x+fit.width/2, y:fit.y+fit.height/2, scaleFactor:1.5, gestureSourceType:'mouse'
  })
  const percent = Math.round(width / 360 * 150)
  assert.equal(await zoom.locator(':checked').innerText(),percent+'%')
  assert.equal(fit.width,width)
  assert.ok(Math.abs((await photo.boundingBox()).width/width-1.5)<.075)
  assert.ok(![50,75,100,125,150,200,250,300].includes(percent))
  const left = await photo.evaluate(img => img.parentElement.scrollLeft)
  assert.ok(left > 0)
  await page.emulateMedia({ colorScheme:'light' })
  await capture('pinch-file')
  await page.locator('.viewer-tabs').getByText('review.md').click()
  await page.locator('.viewer-tabs').getByText('diagram.svg').click()
  await photo.evaluate(img => img.decode())
  assert.equal(await zoom.locator(':checked').innerText(),percent+'%')
  assert.equal(await photo.evaluate(img => img.parentElement.scrollLeft),left)
  await cdp.send('Emulation.setDeviceMetricsOverride', metrics)
  await page.locator('.viewer-tabs button[title="返回右栏"]').click()
  await completed.press('Enter')
  await completedChild.waitFor()
  assert.equal(await page.locator('.phase-completed .child-title').evaluate(el=>getComputedStyle(el).fontWeight),'550')
  await capture('external-expanded')
  await page.locator('.phase-completed h3 button[aria-expanded=true]').click()
  await completed.waitFor()
  assert.equal(await page.locator('.phase-completed .child-line').count(),0)
  assert.equal(await page.locator('.phase-running .child-line').count(),1)
  await completed.click()
  await completedChild.click()
  await page.locator('.turn-input').getByText('确认目录').waitFor()
  assert.equal(await origin.getAttribute('aria-current'),'true')
  await page.locator('.crumbs button',{hasText:'清理旧版文件'}).click()
  await page.locator('.external-entry',{hasText:'外部客户端'}).waitFor()
  closeSync(fd); fd = undefined
  await button('重新检查').click()
  await enabled()
  await textbox.fill('继续核对')
  await button('发送').click()
  await button('取消').click()
  assert.equal(await textbox.inputValue(),'继续核对')
  await button('发送').click()
  fd = openSync(lock,'w')
  await button('确认并发送').click()
  await page.locator('.external-chat [role=alert]').waitFor()
  assert.equal(await textbox.inputValue(),'继续核对')
  assert.equal(readFileSync(record,'utf8').includes('继续核对'),false)
  closeSync(fd); fd = undefined
  await button('重新检查').click()
  await enabled()
  await button('发送').click()
  await button('确认并发送').click()
  await page.locator('.turn-response',{hasText:'收到外部消息'}).waitFor()
  await enabled()
  assert.equal(await page.locator('.rail-chat').count(),2)
  await capture('external-released')
  await textbox.fill('保持运行')
  await button('发送').click()
  await button('确认并发送').click()
  await button('结束对话').waitFor()
  await expanded.waitFor()
  await completedChild.click()
  await page.locator('.crumbs button',{hasText:'清理旧版文件'}).click()
  await button('结束对话').click()
  await enabled()
  assert.equal(await page.locator('.rail-chat').count(),2)
  await page.locator('.rail-chat button:first-child',{hasText:'原生代理测试'}).click()
  await expanded.waitFor()
  const agents = page.locator('.child-line .agent-tree')
  await agents.locator('.finished-agents > summary', {hasText:'1 个子代理已完成'}).click()
  await agents.locator('strong', {hasText:'my-relay'}).waitFor()
  assert.equal(await agents.locator('strong').count(), 1)
  await agents.locator('time', {hasText:'00:04'}).waitFor()
  assert.equal(await page.locator('.phase-completed .child-line').count(), 1)
  await capture('native-agents')
  const nativeId = '12345678-1234-1234-1234-123456789abc'
  const brain = join(home, '.gemini', 'antigravity', 'brain', nativeId)
  const logs = join(brain, '.system_generated', 'logs')
  const uri = join(brain, '.user_uploaded', 'paste.png')
  mkdirSync(logs, { recursive: true })
  mkdirSync(dirname(uri))
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 400
    canvas.getContext('2d').fillRect(0, 0, 400, 150)
    return canvas.toDataURL().split(',')[1]
  })
  writeFileSync(uri, Buffer.from(png, 'base64'))
  writeFileSync(join(logs, 'transcript.jsonl'), ['检查贴图', ''].map(content =>
    JSON.stringify({ type:'USER_INPUT', source:'USER_EXPLICIT', content, media:[{uri}] })).join('\n'))
  const { result } = await cli.request({ type:'command', operationId:'image-dispatch', body:{ kind:'dispatch',
    taskId:'image-task', runId:'image-run', isolation:'shared', projectId:project, prompt:'检查图片',
    label:taskLabel({ title:'检查图片', master_session_id:nativeId, master_source:'Antigravity', master_title:'贴图会话' }),
    execution:{routeId:'codex',model:'gpt-6.3-astra',effort:'low'} } })
  assert.equal(result.status, 'accepted', result.reason)
  const imageOrigin=origin.locator('button:first-child', {hasText:'贴图会话'})
  await imageOrigin.waitFor()
  assert.equal(await imageOrigin.locator('.rail-source').count(),0)
  await button('显示会话来源').click()
  await imageOrigin.getByText('Antigravity：',{exact:true}).waitFor()
  await button('显示会话来源').click()
  assert.equal(await imageOrigin.locator('.rail-source').count(),0)
  await imageOrigin.click()
  const inputs = page.locator('.external-chat .turn-input')
  const photos = inputs.locator('.attachment-open img[alt="paste.png"]')
  await photos.nth(1).waitFor()
  assert.deepEqual(await inputs.allTextContents(), ['检查贴图', ''])
  assert.equal(await photos.first().evaluate(async img => { await img.decode(); return img.naturalWidth }), 260)
  await photos.nth(1).click()
  assert.equal(await page.locator('.image-viewer img').evaluate(async img => { await img.decode(); return img.naturalWidth }), 400)
  await page.keyboard.press('Escape')
  const forkId='12345678-1234-1234-1234-123456789abd'
  const cliRoot=join(home,'.gemini','antigravity-cli')
  const folder=join(cliRoot,'brain',forkId,'.system_generated','logs')
  mkdirSync(folder,{recursive:true})
  const db=new DatabaseSync(join(cliRoot,'conversation_summaries.db'))
  db.exec('CREATE TABLE conversation_summaries(conversation_id,title,workspace_uris,parent_conversation_id,raw_summary)')
  db.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?,?)').run(forkId,'分叉贴图','[]','',
    Buffer.concat([Buffer.from([194,1,36]),Buffer.from(nativeId)]))
  db.close()
  writeFileSync(join(folder,'transcript_full.jsonl'),Array.from({length:16},(_,i)=>[
    {type:'USER_INPUT',source:'USER_EXPLICIT',content:'对照第 '+(i+1)+' 组图片'},
    {type:'PLANNER_RESPONSE',source:'MODEL',content:'核对结果。\n\n'.repeat(9)},
  ]).flat().map(row=>JSON.stringify(row)+'\n').join(''))
  await origin.locator('button:first-child',{hasText:'分叉贴图'}).first().waitFor()
  const timeline=page.locator('.external-chat .timeline')
  await timeline.getByText('对照第 16 组图片').waitFor()
  const anchor=timeline.getByText('对照第 14 组图片')
  await timeline.evaluate(el=>el.scrollTop=180)
  await anchor.waitFor()
  const y=await anchor.evaluate(el=>el.getBoundingClientRect().y)
  await timeline.evaluate(el=>el.scrollTop=150)
  await timeline.locator('[data-index="13"]').waitFor()
  assert.ok(Math.abs(await anchor.evaluate(el=>el.getBoundingClientRect().y)-y-30)<2)
  await page.locator('.fork-origin').click()
  await photos.nth(1).waitFor()
  assert.deepEqual(await inputs.allTextContents(), ['检查贴图', ''])
  writeFileSync(join(logs,'transcript.jsonl'),Array.from({length:16},(_,i)=>
    JSON.stringify({type:'USER_INPUT',source:'USER_EXPLICIT',content:'短消息 '+(i+1)})+'\n').join(''))
  await timeline.getByText('短消息 16',{exact:true}).waitFor()
  await page.waitForFunction(()=>{
    const el=document.querySelector('.external-chat .timeline')
    return el.scrollHeight>el.clientHeight && el.scrollHeight-el.clientHeight-el.scrollTop<2 &&
      el.querySelector('[data-index="15"]')
  })
  assert.deepEqual(errors,[])
  console.log('External and native sessions, cross-run grouping, contention, confirmation and release passed')
} catch (error) {
  if (page && !page.isClosed()) console.error((await page.locator('body').innerText()).slice(0,1200))
  throw error
} finally {
  if (fd !== undefined) closeSync(fd)
  await app?.close()
  await service.close()
}
