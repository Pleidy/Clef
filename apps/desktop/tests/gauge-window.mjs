import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'
import { app, BrowserWindow } from 'electron'
import { floating } from '../src/extensions/usage/gauge'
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
    settings:{enabled:true,floating:true,gaugeSize:94,gaugeDetail:false},rate:0,peak:0,running:5,
    agents:Array.from({length:5},(_,i)=>({title:'工作 '+i,provider:'codex',rate:0,at:now+i}))}
  const feed=new GaugeFeed(rows,assert.fail,()=>{},()=>undefined,()=>{})
  feed.notices=[{turnId:'t0',decision:{requestedAt:now,state:{status:'pending'},prompt:{kind:'approval',text:'同步场次'}}}]
  const cards=feed.cards.bind(feed)
  const command='pnpm --filter @clef/desktop exec vitest run tests/gauge.test.ts tests/sessions.test.ts\npnpm version:check'
  feed.cards=(...args)=>cards(...args).map((c,i)=>({...c,title:i===1?'gauge 布局':'构建项目并核对窗口尺寸和实时会话页在不同分辨率下的布局与长对话滚动位置',
    answer:'报告正文与各项检查结果。\n'.repeat(48),progress:command,note:command+'\n正在执行命令'}))
  let route
  const gauge=floating(import.meta.dirname,feed,r=>{route=r},(key,value)=>{snapshot.settings[key]=value},()=>undefined)
  const other=new BrowserWindow({type:'panel',show:false,frame:false,width:90,height:70})
  await other.loadURL('data:text/html,<button>Other</button>')
  other.showInactive()
  gauge.update(snapshot,false,false)
  const dial=BrowserWindow.getAllWindows().find(w=>w!==other)
  const read=(w,code)=>w.webContents.executeJavaScript(code)
  async function until(test) {while(!await test()) await pause(20)}
  async function click(w,selector) {
    if (!w.isFocused()) w.focus()
    const [x,y]=await read(w,`(()=>{const e=document.querySelector('${selector}');e.scrollIntoView({block:'nearest'})
      const r=e.getBoundingClientRect();return [Math.floor(r.x+r.width/2),Math.floor(r.y+r.height/2)]})()`)
    for (const type of ['mouseMove','mouseDown','mouseUp']) w.webContents.sendInputEvent({type,x,y,button:'left',clickCount:1})
    await pause(80)
  }
  await until(()=>dial.isVisible())
  async function open(){
    await click(dial,'#dial')
    const panel=BrowserWindow.getAllWindows().find(w=>w!==other && w!==dial)
    await until(()=>read(panel,"document.querySelector('#pin')?.getAttribute('aria-label')"))
    assert.ok(panel.isFocused())
    assert.equal(await read(panel,"document.querySelector('#pin').ariaPressed"),'false')
    return panel
  }
  dial.webContents.ipc.emit('toggleGauge',{})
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
  await click(dial,'#dial')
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
  await click(panel,'#fold')
  assert.equal(await read(panel,"document.querySelectorAll('#finished:not([hidden]) .event').length"),3)
  await click(panel,'#fold')
  assert.ok(await read(panel,"document.querySelector('#finished').hidden"))
  assert.ok(await read(panel,`(()=>{
    const [long,short]=document.querySelectorAll('article .title')
    const clipped=el=>el.scrollWidth>el.clientWidth && getComputedStyle(el).textOverflow==='ellipsis'
    return short.scrollWidth===short.clientWidth && clipped(long) && long.clientWidth>=long.parentElement.clientWidth*.5 &&
      [long,short].every(title=>{
        const row=title.parentElement,progress=row.querySelector('.short'),phase=row.querySelector('.phase')
        return clipped(progress) && progress.clientWidth>=row.clientWidth*.32 && phase.scrollWidth===phase.clientWidth
      })
  })()`))
  await click(panel,'#detail')
  const body=code=>read(panel,`(()=>{const el=document.querySelector('article .body');return ${code}})()`)
  const bottom=()=>body('el.scrollHeight>el.clientHeight && el.scrollHeight-el.scrollTop-el.clientHeight<4')
  await until(bottom)
  await body("el.style.width='190px'")
  await until(bottom)
  assert.ok(await body("el.querySelector('.note div').clientHeight<=2*parseFloat(getComputedStyle(el.querySelector('.note div')).lineHeight)+1"))
  await body('el.scrollTop=36')
  await until(()=>body("el.hasAttribute('data-paused')"))
  await body("el.style.width='240px'")
  await pause(80)
  assert.equal(await body('el.scrollTop'),36)
  await body('el.scrollTop=el.scrollHeight')
  await until(()=>body("!el.hasAttribute('data-paused')"))
  await body("el.style.width=''")
  await until(bottom)
  await click(panel,'#next')
  assert.ok(await read(panel,"!document.querySelector('#prev').disabled"))
  await click(panel,'#prev')
  await click(panel,'#brief')
  assert.ok(panel.isFocused() && await read(panel,"document.querySelector('#brief').ariaPressed==='true'"))
  await click(panel,'.wait .go')
  assert.ok(panel.isDestroyed())
  assert.deepEqual(route,{panel:'session',sessionId:'s0',turnId:'t0',runId:'r'})
  gauge.dispose()
  other.destroy()
  clearTimeout(timeout)
  console.log('Gauge focus, toggle, pin, Escape, recent sessions, detail scrolling, paging and review passed')
  app.exit(0)
}).catch(error=>{console.error(error);app.exit(1)})
