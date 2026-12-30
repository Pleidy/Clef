import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import electron from 'electron'
import { _electron } from 'playwright-core'
import { build } from 'vite'
import { transcript, expectedTranscript, childTranscript } from './live-fixture.mjs'
import { chart } from '../../../packages/desktop-ui/preview/fixtures.ts'

using tmp = mkdtempDisposableSync('/tmp/clef-conversation-')
const home = tmp.path
await build({ configFile:false, base:'./', logLevel:'error', build:{ outDir:home, cssCodeSplit:false,
  rolldownOptions:{input:resolve('tests/conversation-window.jsx'),output:{entryFileNames:'session.js',assetFileNames:'[name][extname]'}}} })
writeFileSync(join(home,'index.html'),`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="style.css">
<div class="app-shell folded"><header class="top"><nav class="crumbs"><b>改进目录搜索</b></nav><div id="chat-origin"></div>
<span class="stretch"></span><div id="chat-actions"></div></header><div id="root" class="shell-page"></div></div><script>window.clef={extensions:async()=>({}),onExtensions:()=>()=>{}}</script><script type="module" src="session.js"></script></html>`)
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
  await show('running','.timeline .running-toggle')
  const running = page.locator('.timeline .running-toggle')
  assert.match(await running.innerText(), /正在运行命令/)
  const segment = page.locator('.segment-summary').last()
  assert.equal(await page.locator('.turn-response').last().locator('.segment-summary').count(),0)
  assert.equal(await page.locator('.step-row').count(),0)
  await capture('running')
  await toggle(running)
  await page.locator('.step-row').filter({hasText:'思考过程'}).click()
  await page.locator('.op-detail pre').filter({hasText:'先检查路径比较器'}).waitFor()
  await page.locator('.step-row').filter({hasText:'agent_batch'}).click()
  await page.locator('.dispatch-list button').first().click()
  await page.locator('h2').waitFor()
  assert.equal(await page.evaluate(()=>window.route.sessionId),'child-0')
  await show('ended','.ext-changes')
  const results = page.locator('.phase-completed .child-summary')
  await results.filter({hasText:'已修正排序，复查通过'}).waitFor()
  assert.match(await results.last().innerText(), /^新增 6 个测试，全部通过/)
  assert.match(await page.locator('.phase-failed .child-summary').innerText(), /^执行端无法启动/)
  assert.doesNotMatch(await page.locator('.run-children').innerHTML(), /命令失败|退出码|commandExecution/)
  await capture('ended')
  const round = page.locator('.round-summary').last()
  assert.equal(await round.getAttribute('aria-expanded'),'false')
  await toggle(round)
  await segment.waitFor()
  assert.equal(await segment.getAttribute('aria-expanded'),'false')
  await segment.click()
  await page.locator('.step-row').first().waitFor()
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
  await page.locator('.segment-summary').first().waitFor()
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
  await running.waitFor()
  for (const [long,narrow,away] of [[false,false,false],[true,false,false],[true,false,true],[false,true,false]]) {
    await page.evaluate(([l,n])=>window.finishExample(l,n),[long,narrow])
    const answer=page.getByText('已核对请求编号。',{exact:true})
    await answer.waitFor()
    await delay(150)
    const timeline=page.locator('.timeline')
    if (away) {
      await timeline.evaluate(el=>el.scrollTop-=180)
      await page.getByRole('button',{name:'回到最新'}).waitFor()
    }
    if (narrow) {
      assert.equal(await segment.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true)
      for(const verb of ['已删除','已推送','已发布','已停止']) assert.ok((await segment.innerText()).includes(verb))
      await segment.click()
      await segment.click()
    }
    const before=(await answer.boundingBox()).y
    await page.evaluate(()=>window.finish())
    const header=page.locator('.round-summary')
    if (!away && !narrow) await header.waitFor()
    await delay(180)
    if (away || narrow) assert.equal(await segment.count(),1)
    else assert.equal(await header.getAttribute('aria-expanded'),'false')
    assert.ok(Math.abs((await answer.boundingBox()).y-before)<=2,'final answer moved')
    await page.getByText('连续点击只产生一条任务。').waitFor()
  }
  await page.evaluate(()=>window.pictures())
  const finished = page.locator('.round-summary[aria-label="处理过程"]')
  await finished.waitFor()
  await page.waitForFunction(()=>window.imageRequests.length===3)
  assert.deepEqual(await page.evaluate(()=>window.imageRequests.sort()),['thumb0','thumb1','thumb2'])
  assert.equal(await page.locator('.segment-images button').first().innerText(),'+197')
  await finished.click()
  await page.waitForFunction(()=>window.imageRequests.length >= 9)
  const segments = page.locator('.segment-summary')
  assert.deepEqual(await segments.allInnerTexts(),['已读取 100 个文件','已读取 100 个文件'])
  assert.equal(await page.locator('.segment-images img').count(),6)
  await page.locator('.segment-images button').filter({hasText:'+97'}).first().click()
  await page.locator('.du-gallery dialog').waitFor()
  await page.keyboard.press('ArrowRight')
  await page.waitForFunction(()=>window.imageRequests.includes('original4'))
  assert.deepEqual(await page.evaluate(()=>window.imageRequests.sort()),
    ['original3','original4','thumb0','thumb0','thumb1','thumb1','thumb100','thumb101','thumb102','thumb2','thumb2'])
  await page.keyboard.press('Escape')
  await segments.last().click()
  assert.equal(await page.locator('.step-row').count(),100)
  await page.evaluate(()=>window.deliveryExample([
    {role:'user',text:'提交设计稿'},
    {role:'assistant',text:'',meta:{tools:[{name:'Read',summary:'input',status:'done'},{name:'SendUserFile',summary:'picture',status:'done'}]},
      deliveries:[{slot:1,files:['/project/design/总览.png'],caption:'设计总览',display:'render'}]},
    {role:'assistant',text:'',followUp:{title:'确认设计吗？',options:['确认','调整'],recap:'请核对',blocked:true}},
    {role:'assistant',text:'[Mac 首次设置](design/初次%20设置.png) · [说明](docs/方案.md) · [越界](../outside.md)'},
  ]))
  await page.locator('.recorded-delivery img').waitFor()
  await page.locator('.recorded-follow').getByText('确认设计吗？').waitFor()
  assert.equal(await page.locator('.recorded-follow li').count(),2)
  assert.equal(await page.locator('.du-local').count(),2)
  await page.locator('.du-local').first().click()
  assert.equal(await page.evaluate(()=>decodeURI(window.opened)),'file:///project/design/初次 设置.png')
  await page.evaluate(()=>window.deliveryExample([
    {role:'user',text:'已移走的图片'},
    {role:'assistant',text:'',meta:{tools:[{name:'SendUserFile',summary:'["/project/moved.png"]',status:'done'}]}}
  ],'/project','data:image/png;base64,AAAA'))
  await page.locator('.recorded-delivery .du-photo-error').waitFor()
  await page.locator('.recorded-delivery .du-photo').click()
  await page.locator('.du-photo-window').getByText('图片不可用').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('dialog').waitFor({state:'detached'})
  const delivery = missing => page.evaluate(({missing,charts})=>{
    const files=['搜索耗时','命中率','吞吐量'].map(name=>'/drafts/'+name+'.png')
    const pending=Promise.withResolvers()
    window.loadCharts=pending.resolve
    window.chartReads=0
    window.deliveryExample([
      {role:'user',text:'把这次目录搜索优化的三张趋势图发给我。'},
      {role:'assistant',text:'',meta:{tools:[{name:'SendUserFile',status:'done',summary:'charts'}]},
        deliveries:[{slot:0,files,caption:'目录搜索 · 近七天性能趋势'}]},
      {role:'assistant',text:'搜索耗时下降，命中率和吞吐量都有提升。'}
    ],'/project',async ({href})=>{
      window.chartReads++
      if (!missing) await pending.promise
      const i=files.indexOf(decodeURI(new URL(href).pathname))
      return missing && i===1 ? {kind:'missing'} : {kind:'image',src:charts[i]}
    })
  },{missing,charts:[chart('#60baff',0),chart('#5be3ba',1).replace('viewBox',encodeURIComponent('width="1600" height="880" viewBox')),chart('#c09aff',1)]})
  await delivery(false)
  const thumbs=page.locator('.recorded-delivery .du-photo img')
  await thumbs.nth(2).waitFor()
  const gallery=page.locator('.recorded-delivery .du-gallery')
  const loadingHeight=(await gallery.boundingBox()).height
  assert.equal(await page.locator('.recorded-delivery .du-photo img:not([src])').count(),3)
  await capture('delivery-loading')
  await page.evaluate(()=>window.loadCharts())
  await page.waitForFunction(()=>document.querySelectorAll('.recorded-delivery img[src]').length===3)
  await thumbs.evaluateAll(images=>Promise.all(images.map(image=>image.decode())))
  assert.equal((await gallery.boundingBox()).height,loadingHeight)
  await capture('delivery-images')
  const timeline=page.locator('.timeline')
  await timeline.evaluate(el=>el.scrollTop=el.scrollHeight)
  await gallery.waitFor({state:'detached'})
  await timeline.evaluate(el=>el.scrollTop=0)
  await thumbs.nth(2).waitFor()
  assert.equal(await thumbs.evaluateAll(images=>images.every(image=>!!image.getAttribute('src'))),true)
  assert.equal(await page.evaluate(()=>window.chartReads),3)
  await thumbs.nth(1).click()
  await page.locator('.du-photo-window img[alt="命中率.png"]').waitFor()
  await page.locator('dialog [aria-label="在访达中显示"]').waitFor()
  await capture('delivery-open')
  const photo=page.locator('.du-photo-window img')
  const zoom=page.locator('.du-photo-dialog header button').filter({hasText:/适应|%/})
  const viewport=()=>page.evaluate(()=>[devicePixelRatio,visualViewport.scale])
  const before=await viewport()
  const natural=await photo.evaluate(async img=>{await img.decode();return img.naturalWidth})
  const fit=await photo.boundingBox()
  const cdp=await page.context().newCDPSession(page)
  const x=Math.round(fit.x+fit.width*.35), y=Math.round(fit.y+fit.height*.6)
  await page.mouse.move(x,y)
  await page.keyboard.down('Control')
  await page.mouse.wheel(40,0)
  await page.keyboard.up('Control')
  assert.equal(await zoom.innerText(),'适应')
  const pinch=scaleFactor=>cdp.send('Input.synthesizePinchGesture',{x,y,scaleFactor,gestureSourceType:'mouse'})
  await pinch(2)
  const zoomed=await photo.boundingBox()
  assert.ok(Math.abs(zoomed.width/fit.width-2)<.1, 'pinch 2x: '+zoomed.width/fit.width)
  if (process.env.CLEF_TEST_SHOTS) {
    await page.emulateMedia({colorScheme:'light'})
    await page.screenshot({path:join(process.env.CLEF_TEST_SHOTS,'pinch-zoomed.png')})
  }
  await pinch(.5)
  assert.equal(await zoom.innerText(),'适应')
  for(let i=0;i<4;i++) await page.getByRole('button',{name:'缩小',exact:true}).click()
  assert.equal(await zoom.innerText(),'10%')
  await pinch(.5)
  assert.equal(await zoom.innerText(),'10%')
  await pinch(1.5)
  assert.equal(await zoom.innerText(),'15%')
  const small=await photo.boundingBox()
  assert.ok(Math.abs(small.x+small.width/2-fit.x-fit.width/2)<1)
  assert.ok(Math.abs(small.y+small.height/2-fit.y-fit.height/2)<1)
  await zoom.click()
  await pinch(2)
  const area=page.locator('.du-photo-window')
  const frame=await area.evaluate(el=>{
    const {x,y}=el.getBoundingClientRect()
    return {x,y,width:el.clientWidth,height:el.clientHeight}
  })
  const previous=await photo.boundingBox()
  assert.ok(previous.width>frame.width && previous.height>frame.height)
  await page.mouse.move(x,y)
  await page.keyboard.down('Control')
  await page.mouse.wheel(0,-120)
  await page.keyboard.up('Control')
  await page.waitForFunction(width=>document.querySelector('.du-photo-window img').getBoundingClientRect().width>width,previous.width)
  const box=await photo.boundingBox()
  assert.ok(box.width/previous.width<=1.351)
  assert.ok(Math.abs(box.x+(x-previous.x)*box.width/previous.width-x)<=2)
  assert.ok(Math.abs(box.y+(y-previous.y)*box.height/previous.height-y)<=2)
  const percent=await zoom.innerText()
  assert.equal(percent,Math.round(box.width/natural*100)+'%')
  for (const delta of [-5000,5000]) {
    await page.mouse.wheel(delta,delta)
    await page.waitForFunction(delta=>{
      const el=document.querySelector('.du-photo-window')
      return delta<0 ? !el.scrollTop && !el.scrollLeft :
        el.scrollTop+el.clientHeight>=el.scrollHeight-1 && el.scrollLeft+el.clientWidth>=el.scrollWidth-1
    },delta)
    const edge=await photo.boundingBox()
    assert.ok(edge.x<=frame.x+1 && edge.y<=frame.y+1)
    assert.ok(edge.x+edge.width>=frame.x+frame.width-1 && edge.y+edge.height>=frame.y+frame.height-1)
    assert.equal(await zoom.innerText(),percent)
  }
  await pinch(3)
  assert.equal(await zoom.innerText(),'400%')
  assert.equal((await photo.boundingBox()).width,natural*4)
  assert.deepEqual(await viewport(),before)
  await page.keyboard.press('ArrowRight')
  await page.locator('.du-photo-window img[alt="吞吐量.png"]').waitFor()
  assert.equal(await zoom.innerText(),'适应')
  await page.keyboard.press('Escape')
  await page.locator('dialog').waitFor({state:'detached'})
  await delivery(true)
  await page.locator('.recorded-delivery > span').filter({hasText:'命中率.png · 文件已被清理'}).waitFor()
  await page.waitForFunction(()=>document.querySelectorAll('.recorded-delivery img[src]').length===2)
  assert.deepEqual(await thumbs.evaluateAll(images=>images.map(image=>image.alt)),['搜索耗时.png','吞吐量.png'])
  await capture('delivery-missing')
  await page.evaluate(()=>window.manyImages())
  await page.locator('.du-photo-heading').waitFor()
  assert.equal(await page.locator('.du-thumb').count(),6)
  await page.getByRole('button',{name:'两列大图'}).click()
  assert.equal(await page.locator('.du-thumb').count(),4)
  await page.getByText('查看全部').click()
  await page.locator('dialog .du-thumb').last().waitFor({state:'attached'})
  assert.equal(await page.locator('dialog .du-thumb').count(),54)
  await page.locator('dialog .du-photo').first().click()
  await page.locator('.du-photo-window img').waitFor()
  await page.keyboard.press('ArrowRight')
  await page.locator('dialog header').getByText('2 / 54').waitFor()
  await page.getByRole('button',{name:'放大',exact:true}).click()
  await page.keyboard.press('Escape')
  await page.locator('.du-all-images').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.du-gallery dialog').waitFor({state:'detached'})
  const charts=[chart('#60baff',0),chart('#5be3ba',1)]
  await page.evaluate(charts=>{
    const send=files=>({role:'assistant',text:'',meta:{tools:[{name:'SendUserFile',status:'done',summary:'charts'}]},
      deliveries:[{slot:0,files}]})
    const messages=[{role:'user',text:'生成图表'},send(['a.png','b.png','c.png'])]
    const session={nativeId:'external',driver:'claude',cwd:'/project',writer:null,updatedAt:1}
    window.clef.onExternal=notify=>{
      window.appendCharts=text=>{
        if (!text) messages.push({role:'user',text:'更新图表'},send(['a.png','new.png']))
        else messages.push({role:'assistant',text,commentary:true})
        notify({changed:[session.nativeId]})
      }
      return ()=>{}
    }
    window.clef.providerAdmin=async c=>c.driver==='claude' ?
      {kind:'detail',session,revision:String(messages.length),live:{active:true},next:Number(c.revision) || null,
        replaceFrom:Number(c.revision ?? 0),messages:c.limit?messages.slice(Number(c.revision ?? 0)):[]} :
      {kind:'error',code:'unknown-native-session'}
    const recovery=Promise.withResolvers()
    window.restoreChart=recovery.resolve
    window.chartReads=0
    window.clef.readLocalFile=async ({href})=>{
      window.chartReads++
      if (href.endsWith('/new.png')) {
        if (messages.length===6) return {kind:'missing'}
        window.rechecking=true
        await recovery.promise
      }
      return {kind:'image',src:charts[messages.length>=6?1:0]}
    }
    window.bench()
  },charts)
  await page.waitForFunction(()=>document.querySelectorAll('.recorded-delivery img[src]').length===3)
  await thumbs.evaluateAll(images=>{
    window.firstCharts=images
    const observer=new MutationObserver(changes=>{
      if (changes.some(change=>!change.oldValue || !change.target.getAttribute('src'))) window.lostSource=true
    })
    for (const image of images) observer.observe(image,{attributes:true,attributeFilter:['src'],attributeOldValue:true})
  })
  const updates=[]
  for (const text of ['正在核对样本','正在核对单位']) {
    await page.evaluate(text=>window.appendCharts(text),text)
    await page.getByText(text,{exact:true}).first().waitFor()
    await page.waitForFunction(()=>document.querySelectorAll('.recorded-delivery img[src]').length===3)
    updates.push(await thumbs.evaluateAll(images=>({
      stable:!window.lostSource && images.every((image,i)=>image===window.firstCharts[i]),reads:window.chartReads
    })))
  }
  await page.evaluate(()=>window.appendCharts())
  const removed=page.getByText('new.png · 文件已被清理',{exact:true})
  await removed.waitFor()
  const repeated=page.locator('.recorded-delivery img[alt="a.png"][src]')
  await repeated.nth(1).waitFor()
  const versions=await repeated.evaluateAll((images,charts)=>images.map(img=>charts.indexOf(img.getAttribute('src'))),charts)
  await page.evaluate(()=>window.appendCharts('已恢复文件'))
  await page.waitForFunction(()=>window.rechecking)
  const keptLabel=await removed.isVisible()
  await page.evaluate(()=>window.restoreChart())
  await page.locator('.recorded-delivery img[alt="new.png"][src]').waitFor()
  assert.deepEqual({updates,versions,keptLabel},{
    updates:[{stable:true,reads:3},{stable:true,reads:3}],versions:[0,1],keptLabel:true
  })
  const example=async mode=>{
    await page.evaluate(([mode,image])=>window.liveExample(mode,image),[mode,chart('#60baff',0)])
    if (mode==='child') await page.locator('.session:not(.external-chat) .turn-process code').waitFor()
    else if (mode==='live' || mode==='chat') await page.locator('.external-chat .segment-images img[src]').first().waitFor()
  }
  await example('chat')
  await page.locator('.external-chat .turn-process code').waitFor()
  const original=await page.locator('.external-chat').evaluate(transcript)
  assert.deepEqual(original,expectedTranscript)
  const bubble=el=>getComputedStyle(el).backgroundColor
  await page.locator('.timeline .checklist + .segment .running-toggle').waitFor()
  await capture('session')
  const blue=await page.locator('.external-chat .turn-input').evaluate(bubble)
  await example('child')
  const child=await page.locator('.session').evaluate(transcript)
  assert.deepEqual(child,childTranscript)
  await example('live')
  await page.locator('.pane .du-entry').last().waitFor()
  assert.equal(await page.locator('.pane.external-chat textarea,#chat-origin > *,#chat-actions > *').count(),0)
  const parent=page.locator('.pane.external-chat')
  const firstChild=page.locator('.pane:not(.external-chat)').first()
  await firstChild.locator('.turn-process code').waitFor()
  assert.deepEqual(await parent.evaluate(transcript),original)
  assert.deepEqual(await firstChild.evaluate(transcript),child)
  assert.equal(await page.locator('.pane .running-line,.pane .external-status').count(),0)
  assert.equal(await parent.locator('.pane-model').innerText(),'Claude Code')
  assert.equal(await firstChild.locator('.pane-model').innerText(),'Codex · gpt-5.4')
  for (const pane of [parent,firstChild]) {
    assert.equal(await pane.locator('.turn-input').evaluate(bubble),blue)
    assert.equal(await pane.locator('.pane-focus svg').count(),1)
    assert.equal(await pane.locator('.pane-focus b').innerText(),'正在运行命令')
    assert.match(await pane.locator('.pane-progress').textContent(),/已用 \d+:\d+\s*[34] 项操作/)
  }
  assert.deepEqual(await page.evaluate(()=>window.visibleIds),['child-0','child-1'])
  await capture('live-multi')
  await page.setViewportSize({width:530,height:840})
  await page.waitForFunction(()=>document.querySelectorAll('.pane-slot').length===3 && document.querySelectorAll('.pane-slot:not([inert])').length===1 && window.visibleIds.length===0)
  await capture('live-single')
  await page.setViewportSize({width:1180,height:840})
  await example('scrolled')
  await page.waitForFunction(()=>document.querySelectorAll('.pane .checklist').length===2 &&
    [...document.querySelectorAll('.pane .timeline')].filter(el=>el.scrollTop>100).length===2)
  await page.locator('.pane .timeline').evaluateAll(items=>items.forEach(el=>{el.scrollTop=0}))
  await parent.locator('.pane-focus b').filter({hasText:'1/2 · 核对排序'}).waitFor()
  await firstChild.locator('.pane-focus b').filter({hasText:'1/2 · 检查排序权重'}).waitFor()
  await parent.locator('.segment-images img[src]').waitFor()
  await capture('live-scrolled')
  await example('agy')
  await page.waitForFunction(()=>document.querySelectorAll('.external-chat .segment-summary').length===2)
  assert.deepEqual(await page.evaluate(()=>window.watchers),[])
  console.log('conversation window passed')
} finally {await app.close()}
