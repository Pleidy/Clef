import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'
import { app, BrowserWindow, nativeTheme } from 'electron'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { floating } from '../src/extensions/usage/gauge'
import { liveFixture, scrollText, transcript, expectedTranscript, childTranscript } from './live-fixture.mjs'
import { chart } from '../../../packages/desktop-ui/preview/fixtures.ts'
import { GaugeFeed } from '../src/extensions/usage/gauge-feed'

for (const key of ['home','appData','userData','sessionData','crashDumps','logs']) app.setPath(key,process.env.HOME)
app.dock.hide()
const timeout=setTimeout(()=>{console.error('Gauge window timed out');app.exit(1)},20000)
app.whenReady().then(async()=>{
  const now=Date.now()
  const rows=new Map(['waiting','completed','failed','stopped'].map((state,i)=>[i,{
    title:'任务 '+i,session:'s'+i,run:'r',turnId:'t'+i,provider:'codex',updatedAt:now,state,pending:i?0:1
  }]))
  const snapshot={today:{input:10,output:2},history:{},data:{daily:{}},trend:[],quotas:[],
    settings:{enabled:true,floating:true,gaugeSize:94},rate:0,peak:0,running:5,cpu:95,memory:94,
    agents:Array.from({length:5},(_,i)=>({title:'工作 '+i,provider:'codex',rate:0,at:now+i}))}
  const feed=new GaugeFeed(rows,assert.fail,()=>{},()=>undefined,()=>{})
  feed.notices=[{turnId:'t0',decision:{requestedAt:now,state:{status:'pending'},prompt:{kind:'approval',text:'同步场次'}}}]
  const cards=feed.cards.bind(feed)
  const command='pnpm --filter @clef/desktop exec vitest run tests/gauge.test.ts tests/sessions.test.ts\npnpm version:check'
  let reads=0
  feed.cards=(...args)=>cards(...args).map((c,i)=>({...c,open:true,progress:command,
    title:i===1?'gauge 布局':'构建项目并核对窗口尺寸和实时会话页在不同分辨率下的布局与长对话滚动位置'}))
  let route
  const gauge=floating(import.meta.dirname,feed,r=>{route=r},(key,value)=>{snapshot.settings[key]=value},()=>undefined,ipc=>{
    ipc.handle('externalImage',()=>{reads++;return chart('#60baff',0)})
  })
  const other=new BrowserWindow({type:'panel',show:false,frame:false,width:90,height:70})
  await other.loadURL('data:text/html,<button>Other</button>')
  other.showInactive()
  gauge.update(snapshot,false,false)
  const dial=BrowserWindow.getAllWindows().find(w=>w!==other)
  const read=(w,code)=>w.webContents.executeJavaScript(code)
  async function until(test) {while(!await test()) await pause(20)}
  async function click(w,selector,fraction=.5) {
    if (!w.isFocused()) w.focus()
    const [x,y]=await read(w,`(()=>{const e=document.querySelector('${selector}');e.scrollIntoView({block:'nearest'})
      const r=e.getBoundingClientRect();return [Math.floor(r.x+r.width/2),Math.floor(r.y+r.height*${fraction})]})()`)
    for (const type of ['mouseMove','mouseDown','mouseUp']) w.webContents.sendInputEvent({type,x,y,button:'left',clickCount:1})
    await pause(80)
  }
  await until(()=>dial.isVisible())
  async function open(){
    await click(dial,'#dial',.25)
    const panel=BrowserWindow.getAllWindows().find(w=>w!==other && w!==dial)
    await until(()=>read(panel,"document.querySelector('#pin')?.getAttribute('aria-label')"))
    assert.ok(panel.isFocused())
    assert.equal(await read(panel,"document.querySelector('#pin').ariaPressed"),'false')
    return panel
  }
  dial.webContents.ipc.emit('toggleGauge',{},'live')
  other.focus()
  await until(()=>!gauge.expanded())
  let panel=await open()
  await click(other,'button')
  assert.ok(panel.isDestroyed())
  panel=await open()
  const before=dial.getBounds()
  dial.focus()
  const input=dial.webContents.debugger
  input.attach()
  for (const [type,x] of [['mousePressed',59],['mouseMoved',41],['mouseReleased',41]]) {
    await input.sendCommand('Input.dispatchMouseEvent',{type,x,y:59,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1})
  }
  input.detach()
  await pause(100)
  assert.ok(dial.getBounds().x<before.x && !panel.isDestroyed(),'dragging keeps the panel open')
  await click(dial,'#dial',.25)
  assert.ok(panel.isDestroyed() && !gauge.expanded())
  panel=await open()
  await click(panel,'#pin')
  assert.equal(await read(panel,"document.querySelector('#pin').ariaPressed"),'true')
  await click(other,'button')
  gauge.update(snapshot,false,false)
  await pause(300)
  assert.ok(!panel.isDestroyed() && other.isFocused())
  panel.focus()
  panel.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'})
  await until(()=>panel.isDestroyed())
  panel=await open()
  assert.ok(await read(dial,"document.querySelector('#cpu').parentElement.classList.contains('critical') && document.querySelectorAll('.critical').length===1"))
  assert.ok(await read(panel,"document.querySelector('#content').hidden && document.querySelector('#pending').innerText.includes('1')"))
  await until(()=>read(panel,"document.querySelectorAll('article').length===6 && document.querySelector('article[data-phase=waiting]')!==null"))
  assert.equal(await read(panel,"document.querySelectorAll('article[aria-hidden]').length"),2)
  await read(panel,"document.querySelector('#sessions').scrollLeft=3000")
  await until(()=>read(panel,"document.querySelector('article:last-child .title')!==null && document.querySelector('article:first-child').ariaHidden==='true'"))
  await click(dial,'#dial',.75)
  assert.equal(panel.getBounds().width,500)
  assert.ok(await read(panel,"document.querySelector('#live').hidden && document.querySelector('#detailCPU').parentElement.classList.contains('critical')"))
  assert.equal(await read(panel,"document.querySelectorAll('#finished:not([hidden]) .event').length"),3)
  await click(panel,'#switch')
  assert.ok(await read(panel,"document.querySelector('#content').hidden"))
  await click(panel,'#switch')
  await click(panel,'.wait .go')
  assert.ok(panel.isDestroyed())
  assert.deepEqual(route,{panel:'session',sessionId:'s0',turnId:'t0',runId:'r'})

  rows.clear()
  feed.notices=[]
  const start=Date.now()
  let extra=''
  const {session,rows:children,live}=liveFixture(start)
  Object.assign(snapshot,{today:{input:12000,output:3520},trend:[8,20,37,31,50,48,41],cpu:26,memory:52,rate:41,peak:50,running:3,
    agents:[{title:'Claude Desktop',start:live.startedAt,at:start,phase:'tool',model:'opus',rate:12},
      ...children.map((r,i)=>({title:r.title,provider:r.provider,model:r.model,start:r.startedAt,at:start,rate:i?13:16}))]})
  feed.cards=(...args)=>{
    const {messages,tasks}=liveFixture(start,extra)
    messages.at(-1).meta.images=[{file:'result',name:'0.result.png'}]
    return cards(...args).map((c,i)=>i ? {...c,open:true,detail:true,bodyRev:i===1?1+extra.length:1,title:children[i-1].title,source:'Clef · Codex',body:tasks[i-1]} :
      {...c,open:true,detail:true,bodyRev:1+extra.length,title:session.title,body:{history:{messages,live},id:session.nativeId,driver:session.driver,workspace:session.cwd,children}})
  }
  gauge.update(snapshot,false,false)
  panel=await open()
  await click(panel,'#pin')
  async function capture(name) {
    if (!process.env.CLEF_TEST_SHOTS) return
    for (const scheme of ['light','dark']) {
      nativeTheme.themeSource=scheme
      await pause(180)
      writeFileSync(join(process.env.CLEF_TEST_SHOTS,name+'-'+scheme+'.png'),(await panel.webContents.capturePage()).toPNG())
    }
  }
  await until(()=>read(panel,"document.querySelector('article .running-line .segment-images img[src]')!==null && document.querySelectorAll('article .turn-process code').length===2"))
  const content=i=>read(panel,'('+transcript.toString()+")(document.querySelector('article:nth-child("+i+")'))")
  assert.deepEqual(await content(1),expectedTranscript)
  assert.deepEqual(await content(2),childTranscript)
  const actions=()=>read(panel,"[...document.querySelectorAll('article .body .running-content .clip')].map(el=>el.textContent)")
  const visible=['正在运行命令','正在运行命令','正在运行命令']
  await until(async()=>(await actions()).length===3)
  assert.deepEqual(await actions(),visible)
  assert.ok(await read(panel,"document.querySelector('article .body .checklist + .segment .running-line time') && !document.querySelector('article footer').innerText.includes('已用') && !document.querySelector('article').innerText.includes('×')"))
  await capture('gauge-running')
  extra=scrollText
  gauge.changed()
  const body=code=>read(panel,`(()=>{const el=document.querySelector('article .body');return ${code}})()`)
  const bottom=()=>body("el.scrollHeight>el.clientHeight && el.scrollHeight-el.scrollTop-el.clientHeight<4 && !el.hasAttribute('data-paused')")
  await until(()=>body("el.innerText.includes('第 16 组')"))
  await until(bottom)
  await read(panel,"document.querySelectorAll('article .body').forEach(el=>{el.scrollTop=0})")
  await until(()=>body("el.querySelector('.running-line').getBoundingClientRect().top>el.getBoundingClientRect().bottom"))
  assert.deepEqual(await actions(),visible)
  await capture('gauge-scrolled')
  await read(panel,"document.querySelectorAll('article .body').forEach(el=>{el.scrollTop=el.scrollHeight})")
  await until(bottom)
  assert.deepEqual(await actions(),visible)
  await body("el.style.width='190px'")
  await until(bottom)
  let opened=false
  panel.webContents.ipc.once('openSession',()=>{opened=true})
  await click(panel,'article .segment-summary')
  assert.ok(!opened)
  assert.ok(await body("el.querySelector('.step-list')!==null"))
  await until(()=>body("el.querySelector('.segment-images img[src]')!==null"))
  const loaded=reads
  await body('el.scrollTop=36')
  await until(()=>body("el.hasAttribute('data-paused')"))
  extra+='新增消息'
  gauge.changed()
  await until(()=>body("el.innerText.includes('新增消息')"))
  assert.equal(await body("el.querySelector('.segment-summary').ariaExpanded"),'true')
  assert.equal(reads,loaded)
  await body("el.style.width='240px'")
  await pause(80)
  assert.equal(await body('el.scrollTop'),36)
  await body('el.scrollTop=el.scrollHeight')
  await until(()=>body("!el.hasAttribute('data-paused')"))
  await body("el.style.width=''")
  await until(bottom)
  snapshot.agents[0].phase='waiting'
  gauge.changed()
  await until(()=>read(panel,"document.querySelector('article .phase').innerText.includes('等待确认')"))
  assert.ok(await body("!el.querySelector('.running-line')"))
  snapshot.agents[0].phase='tool'
  gauge.changed()
  await until(()=>read(panel,"document.querySelector('article').dataset.phase==='tool'"))
  assert.deepEqual(await actions(),visible)
  gauge.dispose()
  other.destroy()
  clearTimeout(timeout)
  console.log('Gauge focus, toggle, pin, Escape, recent sessions, detail scrolling, split modes and review passed')
  app.exit(0)
}).catch(error=>{console.error(error);app.exit(1)})
