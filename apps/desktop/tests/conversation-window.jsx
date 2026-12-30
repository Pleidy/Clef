import { createRoot } from 'react-dom/client'
import ExternalChat from '../src/renderer/external-chat'
import '../src/renderer/style.css'
import '../src/renderer/states.css'
import '../src/renderer/shell.css'
import '../src/renderer/panel.css'

const root = createRoot(document.getElementById('root'))
const master = { title: '执行记录', id: 'external', source: 'Claude Code', runs: [] }
const run = { run: 'r', rows: [] }
const navigate = route => { window.route = route }
const noop = () => {}
window.clef.onExternal = () => noop
window.clef.watchExternal = () => noop
const messages = []
const tools = Array.from({length:500}, (_, i) => ({ name:'Read', summary:'file'+i+'.ts', status:'done' }))
for (let i=0;i<500;i++) messages.push({role:'user',text:'检查第 '+i+' 组文件'}, {role:'assistant',text:'第 '+i+' 组文件已检查。',meta:{tools,durationMs:8000}})
const session = { nativeId:'external', driver:'claude', cwd:'/project', writer:null, updatedAt:1 }
window.clef.providerAdmin = async c => c.driver === 'claude' ? {kind:'detail',session,messages:c.limit?messages:[],next:null} :
  {kind:'error',code:'unknown-native-session'}
window.bench = () => root.render(<ExternalChat master={master} run={run} navigate={navigate} records={[]} notices={[]}
  visible panel={noop} externalActivity={noop}/>)

import { Boundary } from '../src/renderer/boundary'
import { AgentPage } from '../src/renderer/subagents'
const now = Date.now()
const examples = [
  ['优化目录搜索的排序','agy','Gemini 3 Pro','running','正在核对同名文件的排序'],
  ['补齐筛选测试','Codex','GPT-5.4','completed','新增 6 个测试，全部通过'],
  ['检查索引刷新','Codex','GPT-5.4','waiting','等待确认刷新范围'],
  ['复核兼容性','OpenCode','Qwen','failed','provider-unavailable']
]
const rows = examples.map(([title,provider,model,state,result],i)=>({title,provider,model,state,result,run:'r',session:'child-'+i,
  masterSessionId:'external',projectId:'atlas',effort:i?'high':undefined,origin:'delegated',turnId:'turn'+i,attempt:'a'+i,
  pending:0, startedAt:now-147000,updatedAt:now, providerEndedAt:state==='running'?undefined:now-36000,failure:state==='failed'?result:undefined}))
const agents = ['路径匹配','测试审查','空目录用例','旧版记录'].map((name,i)=>({name, nativeId:'id'+i,parentId:i===2?'id0':'root',
  status:i===3?'missing':i%2?'completed':'running',operations:[12,9,3,0][i],model:'Gemini 3 Pro',startedAt:i===3?undefined:now-62000,endedAt:i===1?now-12000:undefined,tokens:i===3?undefined:12500}))
const user = text => ({role:'user',text})
const answer = (text,meta,outputs)=>({role:'assistant',text,meta,outputs})
const done = (name,summary,durationMs=1500,status='done')=>({name,summary,durationMs,status})
const reads = ['search.ts','rank.ts','index.ts','path.ts','match.ts','search.test.ts'].map(path=>done('Read',path,610))
const operations = [...reads,done('Grep','sortBy'),done('Grep','rank'),done('Grep','matchPath'),done('Bash','pnpm test',3200),
  done('Edit','rank.ts'),done('Edit','search.test.ts'),done('Bash','pnpm lint',1290,'failed')]
const sample = [
  user('整理一下目录搜索的实现，看看同名文件为什么排在前面。'),
  answer('搜索按文件名打分，路径只参与过滤。同名文件得分相同时，结果取决于索引顺序。',{tools:reads,durationMs:23000}),
  user('让当前目录优先，补齐测试。把排序和测试分开处理。'),
  answer('我先确认排序入口，再分别检查路径匹配和测试覆盖。'),
  answer('',{thinking:'先检查路径比较器，再确认是否影响无搜索词时的默认顺序。',tools:operations},{12:'src/rank.ts  42:7  Unused variable “index”'}),
  answer('',{tools:[done('Read','notes.md',0,'stopped'),done('mcp__clef__agent_batch','agent_batch')]},{1:'session=child-0 session=child-1'}),
  answer('已把当前目录的文件排在同名结果前面。新增的 6 个测试全部通过。',{durationMs:400000,files:[{path:'src/rank.ts',additions:18,deletions:5}]})
]
const child = [user('检查路径匹配逻辑，确认当前目录在相同分数下排在前面。'),
  answer('我会按当前目录、相邻目录和空目录三种情况核对排序。'),
  answer('',{thinking:'先读排序逻辑和现有用例。',tools:operations.slice(0,12)}),
  answer('当前目录的分数已正确计入。我正在检查相同文件名的结果顺序。'),
  answer('',{tools:[done('Bash','pnpm test search',2400,'running')]})]
const main = {...master,title:'改进目录搜索',runs:[{...run,rows}]}
window.clef.turnActivity = () => noop
window.clef.pageError = async name => { window.logged = name }
function Broken() {
  if (window.crash) throw new Error('fixture')
  return <p>恢复成功</p>
}
window.show = mode => {
  window.crash = mode === 'error'
  const ended = mode === 'ended' || mode === 'copy'
  const route = value => {
    navigate(value)
    if (value.agentId) root.render(<AgentPage key={value.agentId} id={value.agentId.slice(8)} visible right row={rows[0]} master={main} navigate={route}/>)
    else if(value.panel === 'session') root.render(<h2>{rows.find(r=>r.session===value.sessionId).title}</h2>)
    else window.show('panel')
  }
  const activeTool = done('Bash','pnpm test search',0,'running')
  const current = ended ? sample : [...sample.slice(0,-1),answer('',{tools:[activeTool]})]
  window.clef.providerAdmin = async c => {
    if (mode==='empty' && c.driver==='claude') return {kind:'error',code:'empty-native-session'}
    if(c.kind === 'subagents') return {kind:'subagents',rootId:'root',agents:c.sessionId===rows[0].session&&!ended?agents:[],
      updates:c.watch.length && c.watch[0].nativeId!=='id3' ? [{revision:'a',replaceFrom:0,detail:{kind:'detail',session:{driver:'agy'},messages:child,next:null}}] : []}
    if(c.driver!=='claude'||mode==='missing') return {kind:'error',code:'unknown-native-session'}
    return {kind:'detail',session,messages:c.limit ? current : [],next:null,
      copyAt:mode==='copy'?now:undefined,clearedAt:mode==='copy'?[2]:undefined,tokens:23820,live:{active:!ended,tools:ended?[]:[activeTool],startedAt:now-216000,phase:'working'}}
  }
  const data = ended ? {...main,runs:[{...run,rows:[
    {...rows[0],state:'completed',providerEndedAt:now,failure:'commandExecution · exit 1',result:'已修正排序，复查通过'},
    rows[1], rows[3]
  ]}]} : main
  window.clef.taskInfo = async id => ({info:{turns:data.runs[0].rows.filter(r=>r.session===id).map(r=>({turnId:r.turnId,outcome:{summary:r.result}}))}})
  root.render(<Boundary key={mode} home={()=>window.show('panel')}>{window.crash?<Broken/>:
    <ExternalChat master={data} run={data.runs[0]} navigate={route} records={[]} notices={[]} right={mode!=='running'}
      visible panel={noop} externalActivity={noop}/>}</Boundary>)
}

import { recordedItems } from '../src/renderer/recorded'
import { Virtual } from '../src/renderer/ui'
window.finishExample = (long, narrow) => {
  const position = {}
  const commands = narrow ? ['rm -rf build','git push origin main','npm publish','pkill node'] : []
  const process = [
    {kind:'commentary',text:'检查请求是否重复提交。'},
    ...operations.concat(commands.map(c=>done('Bash',c))).map(tool=>({kind:'tool',tool})),
    {kind:'commentary',text:'已核对请求编号。'}
  ]
  const render = status => {
    const turn = {status,process,number:1,user:'复查草稿发布流程。',answer:'连续点击只产生一条任务。',files:[]}
    if (long) turn.process=Array.from({length:28},(_,i)=>({kind:'commentary',text:'检查请求 '+i})).concat(process)
    const items=recordedItems({id:'preview',turns:[turn],rows:[],navigate,open:noop})
    root.render(<div className="session" style={{height:760,width:narrow?420:820,flex:'none'}}>
      <div className="split"><div className="session-column"><div className="live"><Virtual key={String(long)+narrow} className="timeline" items={items} position={position} follow
        arrivals={{replies:['1'],requests:new Set()}}/></div></div></div></div>)
  }
  render('running')
  window.finish = ()=>render('completed')
}

import { Process } from '../src/renderer/process'
window.pictures = () => {
  window.imageRequests = []
  const get = async (id,kind) => {
    window.imageRequests.push(kind+id)
    return 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
  }
  const parts = Array.from({length:200},(_,i)=>({
    category:'read',name:'Read',value:'screen'+i,paths:['screen'+i],status:'success',
    images:[{artifactId:String(i),ref:'screen'+i,src:'',thumbnail:()=>get(i,'thumb'),original:()=>get(i,'original')}]
  }))
  parts.splice(100,0,{text:'已核对前半部分',body:'已核对前半部分'})
  parts.push({category:'image',name:'imageGeneration',status:'success'},
    {category:'internal',name:'update_steps',status:'success'},{text:'已生成结果',body:'已生成结果'})
  root.render(<div className="session" style={{width:820}}><Process parts={parts} completed/></div>)
}

import { fileResolver } from '../src/renderer/turn-files'
import { Gallery } from '@clef/desktop-ui/messages'
import { recordedTurns } from '@clef/provider-admin/turns'

window.deliveryExample = (messages, workspace='/project', imageUrl) => {
  const src=imageUrl || 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
  window.clef.readLocalFile=typeof imageUrl==='function' ? imageUrl : async ({href})=>({kind:'image',src,path:href})
  const turns=recordedTurns(messages,[],false,'claude',workspace)
  const items=recordedItems({turns,id:'example',rows:[],workspace,navigate,
    preview:async()=>src, resolveFile:fileResolver(workspace,workspace,[]), open:href=>{window.opened=href}})
  if (typeof imageUrl==='function') {
    // Give the virtual list enough space to unmount the delivery when scrolled away.
    for (let i=0;i<12;i++) items.push({key:'space'+i,height:200,content:<div style={{height:200}}/>})
    return root.render(<div className="session" style={{height:740,padding:12}}>
      <Virtual key={crypto.randomUUID()} className="timeline" items={items} position={{}}/>
    </div>)
  }
  root.render(<div className="session" style={{width:810,overflow:'auto',padding:12}}>
    <div className="timeline" style={{display:'block',overflow:'auto'}}>{items.map(i=><div key={i.key}>{i.content}</div>)}</div>
  </div>)
}
window.manyImages = sources => {
  const images=Array.from({length:54},(_,i)=>({artifactId:String(i),ref:'design/preview-'+i+'.png',
    src:sources?.[i] || 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='}))
  root.render(<div className="du du-messages" style={{width:740,margin:'auto'}}><Gallery images={images}/></div>)
}

import Live from '../src/renderer/home/live'
import '../src/renderer/home/home.css'
import { Overview } from '../src/renderer/model'
import { liveSessions } from '../src/renderer/tree'
import { SessionPage } from '../src/renderer/session'
import { liveFixture, scrollText } from './live-fixture.mjs'

window.liveExample = (mode, image) => {
  const {session,rows,messages,live,tasks}=liveFixture(Date.now(),mode==='scrolled'?scrollText:'')
  const model=new Overview()
  const masterSessionId=session.nativeId
  model.runs.set(JSON.stringify([masterSessionId,'batch']),{run:'batch',masterSessionId,masterTitle:session.title,source:'Claude Code'})
  const tree=model.tree(rows)
  const main=tree.masters.get(masterSessionId)
  const panes=liveSessions(tree,rows,{},[],new Set([masterSessionId]))
  window.watchers=[]
  window.clef.watchExternal=id=>{window.watchers.push(id);return noop}
  window.clef.previewExternalImage=async()=>image
  window.clef.taskSetup=async()=>({routes:[{id:'codex',name:'Codex',route:{kind:'native',driver:'codex'},presets:[]}]})
  window.clef.taskModels=async()=>[{id:'default',label:'Default',efforts:[]}]
  window.clef.showSession=async ids=>{window.visibleIds=ids}
  window.clef.providerAdmin=async c=>{
    if (c.driver!==(mode==='agy'?'agy':'claude')) return {kind:'error',code:'unknown-native-session'}
    return {kind:'detail',session:{...session,driver:c.driver,nativeId:c.nativeId},messages:c.limit?messages:[],live,next:null}
  }
  const common={navigate,records:rows,notices:[],panel:noop,externalActivity:noop}
  if(mode==='chat') return root.render(<ExternalChat key={mode} master={main} {...common} visible/>)
  if(mode==='agy') return root.render(<>{['a','b'].map(id=>
    <ExternalChat key={id} master={{id,title:id,source:'Antigravity',runs:[]}} {...common} visible pane={{position:{},waiting:0}}/>)}</>)
  for (const {row,turn,messages} of tasks) {
    const view=model.view(row.session)
    view.turns.set(row.turnId,turn)
    for (const block of messages) view.blocks.set(block.messageId,block)
  }
  window.clef.turnActivity=(id,_,send)=>{
    send(tasks.find(task=>task.turn.turnId===id).activity)
    return noop
  }
  const child=(row,visible,pane)=><SessionPage pane={pane} row={row} visible={visible} view={model.view(row.session)}
    open={noop} selection={{master:main,navigate}} detail={{info:tasks.find(task=>task.row===row).info}}/>
  if(mode==='child') return root.render(child(rows[0],true,false))
  document.querySelector('.crumbs b').textContent='实时会话'
  root.render(<Live key={mode} rows={panes} subscriptions={{current:null}} position={{left:0,manualUntil:0}} render={({row,route,waiting},visible)=>
    row ? child(row,visible,true) :
    <ExternalChat master={main} {...common} visible={visible} pane={{position:model.view(main.id).pane,waiting,route}}/>}/>)
}
