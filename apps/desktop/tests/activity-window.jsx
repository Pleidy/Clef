import Live from '../src/renderer/home/live'
import '../src/renderer/home/home.css'
import { createRoot } from 'react-dom/client'
import { SessionPage } from '../src/renderer/session'
import { SessionTree } from '../src/renderer/session-tree'
import { rowKey, View } from '../src/renderer/model'
import { verification } from '@clef/product/checks'
import '../src/renderer/style.css'
import '../src/renderer/panel.css'

const root = createRoot(document.getElementById('root'))
const navigate = route => window.calls.push(route)
const master = { title: '目录搜索', id: 'main', runs: [] }
const run = { run: 'run', number: '1', rows: [] }
const success = (title, fields) => ({ kind: 'tool', title, status: 'success', durationMs: 230, ...fields })
const agents = ['调用分析', '测试审查'].map((title, i) => ({ kind: 'agent', title, launched: true, status: 'running',
  prompt: i ? '核对空目录的搜索用例。' : '检查搜索结果的排序方式。' }))
const agy = [success('read_file · src/search.ts:1-24', { category:'read', paths:['src/search.ts'], output: 'export function search(entries, query) { … }' }),
  success('search_web · Array.prototype.toSorted', { category:'search' }), success('pnpm test', { command: 'pnpm test', output: '12 tests passed', durationMs: 2480 }),
  success('write_file · src/search.ts', { changes: [{ path: 'src/search.ts' }], output: 'Updated src/search.ts' }), ...agents]
const actions = [success('cat src/search.ts', { command: 'cat src/search.ts' }), success('rg query src', { command: 'rg query src', status:'failed', exitCode:1 }),
  ...['npm test', 'npm run lint'].map((title, i) => success(title, { command: title, status: 'failed', exitCode: 1,
    output: i ? 'src/search.ts  14:7  error  Unused variable “index”' : 'Expected 2 results' })),
  success('fileChange', { changes:[{path:'src/search.ts'}] }), success('manage_task · list'), success('git commit -m "调整搜索排序"', { command: 'git commit' })]
const summaries = ['已更新搜索排序。', '验证后调整了提示语。', '状态：等外部 · 等待索引服务恢复', '状态：等决定 · 确认默认排序', '测试未通过。']
const test = { command: 'pnpm test', exitCode: 0, durationMs: 1240 }
const reports = [['edit', test], ['edit', test, 'edit'], [], [], ['edit', { ...test, exitCode: 1 }]]
window.show = (name, index = 0) => {
  const view = new View()
  const error = name.startsWith('error/')
  const handoff = name === 'handoff'
  const live = ['waiting', 'stuck', 'command', 'stream'].includes(name)
  const state = name === 'stopped' ? 'stopped' : error ? 'failed' : live ? 'running' : 'completed'
  const result = error ? name.slice(6) : handoff ? summaries[index] : undefined
  const report = handoff ? verification(reports[index]) : undefined
  const steps = name === 'agy' ? agy : name === 'waiting' ? agents :
    name === 'actions' ? actions : name === 'stream' ? [success('pnpm lint',{command:'pnpm lint',output:'OK'}), success('pnpm test', { command: 'pnpm test', status: 'running', output: 'Pass\n'.repeat(20) })] : []
  const session = name + index
  const provider = error && !result.includes('agy') ? 'claude' : ['actions', 'stream', 'handoff'].includes(name) ? 'codex' : 'agy'
  const row = { session, startedAt:Date.now()-64000, attempt: 'a', turnId: 't', run: 'run', projectId: 'Atlas', title: '搜索结果', state, provider,
    checks: report?.checks, origin: handoff ? 'delegated' : 'main', agentCount: 2, stalled: name === 'stuck', repeatedCommand: name === 'stuck' ? { times:8, command:'pnpm test' } : undefined,
    activity: name === 'command' ? 'commandExecution' :
      name === 'waiting' ? 'waitingForAgents' : undefined }
  const detail = { info: { status: 'open', queue: [], capabilities: { commands: [] }, workspaceId: 'Atlas',
    artifacts: report?.reason || report?.checks === 'passed' ? [{ kind: 'file', turnId: 't' }] : [],
    turns: [{ turnId: 't', input: '检查目录搜索结果的排序。', status: live ? state : 'ended' }] },
    usage: { turns: [], quotas: [{ routeId: provider, resetsAt: Date.now() + 7200000 }] } }
  view.turns.set('t', { sessionId: session, turnId: 't', attemptId: 'a', progress: [state], result, checks: row.checks })
  window.calls = []
  window.activityReads = 0
  window.clef.turnActivity = (_, __, send) => {
    window.activityReads++
    const update = () => send({ steps: steps.map((step, i) => ({ ...step, id: String(i) })), images: [], verification: report,
      messages: [{ id: 'start', index: 0 }] })
    window.complete = () => { steps[1].status = 'success'; update() }
    update()
    return () => {}
  }
  const selection = handoff ? { master, run, navigate } : { navigate }
  let target
  let cached = name === 'stream' && !index
  window.authorize = () => { cached = false; render() }
  const render = () => root.render(<SessionPage key={session} cached={cached} target={target} row={row} view={view} detail={detail} visible open={()=>{}} selection={selection}/>)
  window.endTurn = () => {
    row.state = 'completed'
    detail.info.turns[0].status = 'ended'
    view.turns.get('t').progress.push('completed')
    render()
  }
  window.ask = () => {
    view.requests.set('q',{requestId:'q',turnId:'t',attemptId:'a',revision:1,requestedAt:Date.now(),
      prompt:{kind:'approval',text:'pnpm test',sessionApproval:false},state:{status:'pending'}})
    render()
  }
  window.jumpStep = stepId => { target = { turnId:'t',stepId }; render() }
  window.append = (messageId, count, kind = 'text') => {
    const prior = view.blocks.get(messageId)
    view.blocks.set(messageId, { sessionId: session, turnId: 't', messageId, blockId: 'text', version: (prior?.version ?? 0) + 1,
      kind, mode: 'replace', text: (prior?.text ?? '') + Array.from({ length: count }, (_, i) =>
        '已核对第 ' + (i + 1) + ' 组目录，名称和更新时间的排序符合预期。').join('\n\n') })
    render()
  }
  if (name === 'history') {
    view.scroll = 85
    view.earlier = 'old'
    const history = from => {
      view.turns.clear()
      view.blocks.clear()
      detail.info.turns = []
      for (let i = from; i <= 24; i++) {
        const turnId = i === 24 ? 't' : 'turn' + i
        view.turns.set(turnId, { sessionId: session, turnId, attemptId: 'a', progress: ['completed'] })
        detail.info.turns.push({ turnId, input: '历史提问 ' + i, status: 'ended' })
        view.blocks.set(turnId, { sessionId: session, turnId, messageId: 'start', blockId: 'text', version: 1,
          kind: 'text', mode: 'final', text: '历史回复 ' + i })
      }
      render()
    }
    window.clef.moreHistory = () => { view.earlier = undefined; history(0) }
    window.resumeHistory = () => { window.clef.turnActivity = (_, __, send) => { send({ steps: [], images: [], messages: [] }); return () => {} }; render() }
    window.jump = turnId => { target = { turnId }; render() }
    history(6)
  } else if (name === 'stream') window.append('start', 30)
  else render()
}

window.liveGrid = () => {
  const position = {left:0,manualUntil:0}
  const rows = Array.from({length:9},(_,i)=>({session:'live'+i,turnId:'t'+i,attempt:'a',state:'running',origin:'main',activity:'fileChange',
    projectId:'Atlas',provider:'codex',title:'搜索排序',run:'run'+i}))
  const views = rows.map(({session,turnId})=>{
    const view = new View()
    view.turns.set(turnId,{sessionId:session,turnId,attemptId:'a',progress:['running']})
    view.blocks.set('m',{sessionId:session,turnId,messageId:'m',blockId:'text',kind:'text',mode:'final',text:'A：成立。下面核对排序结果。',version:1})
    return view
  })
  const ids = ['cmd','bash','acp']
  const steps = ids.map((id,i)=>success('test '+id,{id,command:'test '+id,startedAt:20+i}))
  for (const [i,stepId] of [...ids,undefined,undefined,undefined].entries()) {
    views[0].requests.set(String(i),{requestId:String(i),turnId:'t0',attemptId:'a',revision:1,stepId,requestedAt:i,
      prompt:{kind:'approval',text:'test '+(stepId ?? i)},state:{status:'delivered',result:{actorId:'cli',decidedAt:i,choice:{kind:'approve',scope:'once'}}}})
  }
  window.clef.showSession = async () => {}
  window.clef.turnActivity = (_,__,send) => {
    send({steps,images:[],messages:[{id:'m',index:0,at:10,questions:[{options:['继续','取消']}]}]})
    return () => {}
  }
  window.resizeGrid = (count,lines) => {
    if (lines) views[0].blocks.get('m').text = '检查排序。\n\n'.repeat(lines)
    root.render(<Live rows={rows.slice(0,count).map(row=>({id:row.session,key:rowKey(row),row}))} position={position} subscriptions={{current:null}} render={({row},visible) =>
      <SessionPage pane visible={visible} row={row} view={views[rows.indexOf(row)]} open={()=>{}} selection={{navigate}}
        detail={{info:{turns:[{turnId:row.turnId,status:'running',input:'核对目录排序。'}],queue:[],artifacts:[],capabilities:{commands:[]},status:'open',workspaceId:'Atlas'}}}/>}/>)
  }
  window.resizeGrid(1)
}

window.historyRail = () => {
  window.clef.showTree = async () => {}
  localStorage.sessionList = JSON.stringify({mode:'none',sort:'title'})
  const standalone = Array.from({length:120}, (_,i) => ({session:'s'+i,run:'r'+i,title:'历史 '+i,projectId:'Atlas',origin:'main',state:'completed'}))
  const tree = {standalone,masters:new Map(),creation:new Map()}
  root.render(<div className="rail" style={{display:'flex',flexDirection:'column',height:480}}>
    <SessionTree tree={tree} flags={{}} projects={new Map()} route={{}} visible navigate={navigate}/>
  </div>)
}
