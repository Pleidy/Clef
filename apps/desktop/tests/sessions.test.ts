import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { LocalEngine } from '@clef/client-runtime/local'
import type { Decision, MessageBlock, SessionSummary, WireFrame } from '@clef/contracts'
import * as wire from '@clef/wire'
import { expect, it, vi } from 'vitest'
import { Sessions } from '../src/main/sessions'
import { latestQuestion } from '../src/renderer/quick-reply'
import { DecisionCard, DecisionHistory, deliveryLabel } from '../src/renderer/decision'
import { quotaRecovery, activityLabel, sessionStateLabel, checkLabel, elapsed, groups, isLive, matches, mergeLabel, Overview, sessionDetail, stateCount, status } from '../src/renderer/model'
import { Badge, Elapsed } from '../src/renderer/ui'
import { currentProgress, type TurnActivity, startupHint, type SessionEvent, type TaskInfo } from '../src/ports'

const row: SessionSummary = {
  run: '发布', provider: 'codex', state: 'running', title: '主任务', session: 'main', attempt: 'a1',
  origin: 'main', projectId: '/tmp/project', turnId: 't1', pending: 0, checkpoint: 'none', merge: 'unavailable'
}

it('isolates list, session and native agent notifications without a browser clock', () => {
  const model = new Overview()
  const list = vi.fn(), session = vi.fn(), agents = vi.fn()
  model.subscribeList(list)
  const stop = model.subscribeSession('main')(session)
  model.subscribeAgents('t1')(agents)
  model.apply({kind:'projection',session:null,reset:true,items:[{revision:1,item:{kind:'sessionSummary',value:row}}]})
  const records = model.list()
  const block: MessageBlock = {sessionId:'main',turnId:'t1',messageId:'m',blockId:'b',version:1,kind:'text',mode:'replace',text:'hello'}
  model.apply({kind:'block',session:'main',block})
  model.apply({kind:'output',session:'main',chunk:{commandId:'c',offset:0,data:'YQ=='}})
  model.apply({kind:'projection',session:null,agentTurn:'t1',reset:false,items:[{revision:1,
    item:{kind:'nativeAgent',value:{turnId:'t1',agentId:'a',title:'检查',state:'running'}}}]})
  expect(model.list()).toBe(records)
  expect([model.listSnapshot(),model.sessionSnapshot('main'),model.agentSnapshot('t1')]).toEqual([1,2,1])
  expect([model.sessionSnapshot('other'),model.agentSnapshot('other')]).toEqual([0,0])
  stop()
  model.apply({kind:'block',session:'main',block:{...block,version:2}})
  expect([list.mock.calls.length,session.mock.calls.length,agents.mock.calls.length]).toEqual([1,2,1])
})

it('refreshes task details on queue publications and turn changes, independently of streaming timestamps', () => {
  const model = new Overview()
  const summary = (updatedAt:number) => model.apply({kind:'projection',session:null,reset:false,items:[
    {revision:1,item:{kind:'sessionSummary',value:{...row,updatedAt}}}]})
  summary(1)
  const view = model.view(row.session)
  summary(2)
  expect(view.taskRevision).toBe(0)
  summary(2)
  expect(view.taskRevision).toBe(1)
  model.apply({kind:'projection',session:row.session,reset:false,items:[{revision:1,item:{kind:'sessionTurn',
    value:{sessionId:row.session,attemptId:row.attempt,turnId:row.turnId,progress:['running'],checkpoint:'none',merge:'unavailable'}}}]})
  expect(view.taskRevision).toBe(2)
})

it('previews the most recent 30 tasks but authorizes activity only after this visit’s taskInfo resolves', async () => {
  const old = {checkoutRoot:'/old'} as TaskInfo
  for (let i=0;i<30;i++) sessionDetail(String(i),old)
  expect(sessionDetail('0')).toEqual({detail:old,authorized:false})
  sessionDetail('30',old)
  expect(sessionDetail('1').detail).toBeUndefined()
  const request = Promise.withResolvers<TaskInfo>()
  const loaded = request.promise.then(data => sessionDetail('0',data))
  expect(sessionDetail('0').authorized).toBe(false)
  const fresh = {checkoutRoot:'/new'} as TaskInfo
  request.resolve(fresh)
  expect(await loaded).toEqual({detail:fresh,authorized:true})
  expect(sessionDetail('0')).toEqual({detail:fresh,authorized:false})
})

it('shows the quota reset minute and only adds the date for another day', () => {
  const reset = new Date(2026, 11, 24, 2, 33, 45).getTime()
  expect(quotaRecovery(reset, reset - 60000)).toBe('02:33 恢复')
  expect(quotaRecovery(reset, reset - 86400000)).toBe('12月24日 02:33 恢复')
})

it('labels stalled commands, subagents and unknown activities without leaking wire identifiers', () => {
  const command = { ...row, activity: 'commandExecution', stalled: true } as const
  expect(sessionStateLabel(command)).toBe('可能在原地打转')
  expect(activityLabel(command)).toBe('执行命令')
  expect(activityLabel({ ...row, activity: 'waitingForAgents' })).toBe('等待子代理')
  expect(activityLabel({ ...row, activity: 'dynamicToolCall' })).toBe('正在调用工具')
  expect(activityLabel({ ...row, activity: 'unknownOperation' })).toBe('正在执行')
  expect(activityLabel({ ...row, activity: 'write_file' })).toBe('修改文件')
})

it('shows retry progress and distinguishes an interrupted reply from a rejected send', () => {
  const activity = '正在重试 3/10 · 服务器错误（HTTP 526）'
  expect(activityLabel({ ...row, activity, stalled: true })).toBe(activity)
  const zh = (text: string) => text
  const en = (_: string, text: string) => text
  expect(startupHint('server_error: HTTP 526', zh)).toContain('HTTP 526')
  expect(startupHint('authentication_failed: expired', en)).toContain('claude')
  for (const reason of ['exit-changed', 'exit-lost']) {
    expect(startupHint(reason, zh)).toContain('Claude 已停止')
    expect(startupHint(reason, en)).toContain('preserved')
  }
})

it('keeps untranslated Codex retry text with full-width parentheses in English', () => {
  vi.stubGlobal('document', { documentElement: { lang: 'en' } })
  try {
    expect(activityLabel({ ...row, activity: '正在重试 · 连接中断（重连中）' })).toBe('Retrying · 连接中断（重连中）')
  } finally { vi.unstubAllGlobals() }
})

it('groups by run, uses the parent identity, and keeps end time independent from checkpoint', () => {
  const model = new Overview()
  model.apply({ kind: 'projection', session: null, reset: true, items: [
    { revision: 1, item: { kind: 'sessionSummary', value: {
      ...row, session: 'child', parentSessionId: 'main', origin: 'delegated', attempt: 'a2', turnId: 't2',
      title: '子任务', pending: 1, startedAt: 1000, providerEndedAt: 65000, checkpoint: 'pending', state: 'completed'
    } } },
    { revision: 1, item: { kind: 'sessionSummary', value: row } },
    { revision: 1, item: { kind: 'sessionSummary', value: { ...row, run: 'other' } } }
  ] })
  const runs = groups(model.list())
  expect(runs).toHaveLength(2)
  expect(runs[0].title).toBe('发布')
  const [main, child] = runs[0].rows
  expect(main).toMatchObject({ depth: 0, origin: 'main' })
  expect(child).toMatchObject({ depth: 1, projectId: '/tmp/project', state: 'completed' })
  expect(matches(child, 'waiting')).toBe(true)
  expect(elapsed(child, 999000)).toBe('01:04')
  expect(elapsed(main, 999000)).toBe('—')
  expect(matches({ ...row, state: 'unknown' }, 'review')).toBe(true)
  expect(stateCount(status('unknown'))).toBe(' 个等待你')
  expect(stateCount(status('stopped'))).toBe(' 个已中断')
  expect(renderToStaticMarkup(createElement(Badge, { state: 'responding' }))).toContain('进行中')
})

it('shows the latest master source when older runs have no source', () => {
  const model = new Overview()
  const masterSessionId = 'external'
  const first = { masterSessionId, run: 'first', total: 1, completed: 1 }
  model.apply({ kind: 'projection', session: null, reset: true, items: [
    { revision: 1, item: { kind: 'orchestrationRun', value: first } },
    { revision: 1, item: { kind: 'orchestrationRun', value: { ...first, run: 'second', source: 'CLI' } } },
  ] })
  const tree = model.tree(['first', 'second'].map(run => ({ ...row, session: run, run, masterSessionId })))
  expect(tree.masters.get(masterSessionId)?.source).toBe('CLI')
})

it('keeps execution, checks and merge independent in the overview and live panes', () => {
  const review = { ...row, state: 'completed', checks: 'failed', merge: 'ready', pending: 1 } as const
  expect(isLive(review)).toBe(true)
  expect(checkLabel(review.checks)).toBe('验证失败')
  expect(mergeLabel(review.merge)).toBe('待合并')
  expect(isLive({ ...review, merge: 'merged', pending: 0 })).toBe(false)
  expect(activityLabel({ ...row, activity: 'commandExecution' })).toBe('执行命令')
  expect(activityLabel({ ...review, failure: 'commandExecution · exit 1' })).toBe('待合并')
  expect(checkLabel(undefined)).toBe('未知')
})

it('shows measured milliseconds, live seconds and unknown session times in both views', () => {
  const startedAt = 1796876523863
  const render = (fields: Partial<SessionSummary>) =>
    renderToStaticMarkup(createElement(Elapsed, { row: { ...row, startedAt, ...fields } }))
  vi.useFakeTimers()
  try {
    vi.setSystemTime(startedAt + 1000)
    expect(render({})).toBe('<time>00:01</time>')
    vi.advanceTimersByTime(1000)
    expect(render({})).toBe('<time>00:02</time>')
    expect(render({ state: 'completed', providerEndedAt: startedAt + 37 })).toBe('<time>37 ms</time>')
    expect(render({ state: 'completed' })).toBe('<time>—</time>')
    expect(render({ startedAt: undefined })).toBe('<time>—</time>')
  } finally {
    vi.useRealTimers()
  }
})

it('renders the complete approval only with its offered scopes and names the winner on delivery', () => {
  const request: Decision = {
    requestId: 'request', attemptId: 'a', turnId: 't', revision: 1, requestedAt: 10,
    prompt: { kind: 'approval', text: '确认更新测试快照', sessionApproval: false }, impact: '覆盖现有文件',
    risk: 'high', state: { status: 'pending' }
  }
  const render = () => renderToStaticMarkup(createElement(DecisionCard, { decision: request, row }))
  const html = render()
  expect(html).toContain('确认更新测试快照')
  expect(html).toContain('覆盖现有文件')
  expect(html).toContain('允许一次')
  expect(html).not.toContain('本次会话允许')
  request.state = { status: 'delivered', deliveredAt: 20, result: {
    actorId: 'mobile', decidedAt: 19, choice: { kind: 'reject', reason: '保留现场' }
  } }
  const decided = render()
  expect(decided).toContain('手机')
  expect(decided).toContain('保留现场')
  expect(decided).not.toContain('<button')
})

it('keeps the reading position and replaces repeated deltas with the final block', () => {
  const overview = new Overview()
  const view = overview.view('s')
  const block: MessageBlock = { sessionId: 's', turnId: 'n', messageId: 'm', blockId: 'b',
    version: 1, kind: 'text', mode: 'delta', text: '好' }
  view.pane.scroll = 78
  view.scroll = 42
  view.block(block)
  expect(view.block({ ...block, version: 3 })).toBe(false)
  view.block({ ...block, version: 2 })
  const snapshot = [...view.blocks.values()][0]
  expect(snapshot).toMatchObject({ text: '好好', mode: 'replace', version: 2 })
  const restored = new Overview().view('s')
  expect(restored.block(snapshot)).toBe(true)
  expect(restored.block({ ...block, version: 3, text: '读' })).toBe(true)
  expect([...restored.blocks.values()][0].text).toBe('好好读')
  overview.view('other').scroll = 13
  overview.apply({ kind: 'offline' })
  view.block({ ...block, version: 3, mode: 'final', text: '好好。' })
  view.block({ ...block, version: 4 })
  expect(overview.view('s').scroll).toBe(42)
  expect(overview.view('s').pane.scroll).toBe(78)
  expect([...view.blocks.values()].map(b => b.text)).toEqual(['好好。'])
})

it('retries failed desktop connections with capped exponential delays', async () => {
  vi.useFakeTimers()
  const connect = vi.spyOn(wire, 'connectUnix').mockRejectedValue(Error('offline'))
  const sessions = new Sessions(new LocalEngine(undefined, 'desktop'), () => {})
  try {
    await sessions.connect()
    for (const [index, delay] of [1000, 2000, 4000, 8000, 8000].entries()) {
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(connect).toHaveBeenCalledTimes(index + 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(connect).toHaveBeenCalledTimes(index + 2)
    }
  } finally {
    sessions.close()
    connect.mockRestore()
    vi.useRealTimers()
  }
})

it('resumes a hidden window’s agent subscription without remounting the conversation', async () => {
  const overview = new Overview()
  const subscriptions: string[] = []
  const link: wire.WireSession = {
    closed: new Promise(() => {}), close() {},
    send(message) {
      const frame = message as WireFrame
      if (frame.type === 'command' && frame.body.kind === 'subscribe' && frame.body.cursor.stream === 'agents/turn')
        subscriptions.push(frame.body.subscriptionId)
    }
  }
  let receive!: (frame: WireFrame) => void
  const connect = vi.spyOn(wire, 'connectUnix').mockImplementation(async (_, endpoint) => {
    receive = frame => endpoint.onMessage(frame, link)
    return link
  })
  const sessions = new Sessions(new LocalEngine(undefined, 'desktop'), event => overview.apply(event))
  try {
    await sessions.connect()
    receive({ type: 'welcome', versions: wire.versions, version: wire.versions.max, host: wire.localHost })
    sessions.showTree(['turn'])
    const item = { turnId: 'turn', agentId: 'agent', title: '核对接口' }
    const watermark = { host: wire.localHost, stream:'agents/turn', seq:1, generation:1 }
    receive({ type:'snapshot', subscriptionId:subscriptions[0], watermark, next:null, items:[
      { revision:1, item:{ kind:'nativeAgent', value:{ ...item, state:'running' } } }
    ] })
    expect(overview.agents.get('turn')?.get('agent')?.state).toBe('running')
    sessions.showTree(false)
    sessions.showTree(true)
    expect(subscriptions).toHaveLength(2)
    receive({ type:'event', subscriptionId:subscriptions[1], source:'provider', cursor:{...watermark, seq:2},
      projection:{ revision:2, item:{kind:'nativeAgent', value:{ ...item, state:'completed' }} } })
    expect(overview.agents.get('turn')?.get('agent')?.state).toBe('completed')
  } finally {
    sessions.close()
    connect.mockRestore()
  }
})

it('retains current turn blocks through history snapshots and a late block from an older turn', async () => {
  let receive!: (frame: WireFrame) => void
  let subscriptionId = ''
  const link: wire.WireSession = {
    closed: new Promise(() => {}), close() {},
    send(value) {
      const frame = value as WireFrame
      if (frame.type === 'command' && frame.body.kind === 'subscribe') subscriptionId = frame.body.subscriptionId
    }
  }
  const connect = vi.spyOn(wire, 'connectUnix').mockImplementation(async (_, endpoint) => {
    receive = frame => endpoint.onMessage(frame, link)
    return link
  })
  const sessions = new Sessions(new LocalEngine(undefined, 'desktop'), () => {})
  const block = (turnId: string) => ({ sessionId:'s',turnId,messageId:'m',blockId:'b',
    kind:'text',mode:'replace',version:1,text:turnId } as const)
  const snapshot = (...ids: string[]) => receive({type:'snapshot',subscriptionId,next:null,
    watermark:{host:wire.localHost,stream:'session/s',generation:1,seq:10},
    items:ids.map(id=>({revision:1,item:{kind:'block',value:block(id)}}))})
  try {
    await sessions.connect()
    receive({type:'welcome',versions:wire.versions,version:wire.versions.max,host:wire.localHost})
    sessions.watchSessions(['s'])
    sessions.show('s')
    snapshot('previous','current')
    expect(sessions.turnBlocks('s','current')).toEqual([block('current')])
    sessions.moreHistory('s','earlier')
    snapshot('earlier','previous','current')
    expect(sessions.turnBlocks('s','current')).toEqual([block('current')])
    receive({type:'block',subscriptionId,block:{...block('previous'),version:2,text:'late'}})
    expect(sessions.turnBlocks('s','current')).toEqual([block('current')])
  } finally {
    sessions.close()
    connect.mockRestore()
  }
})

it('subscribes only to the visible detail and resumes the last complete watermark', async () => {
  let receive!: (frame: WireFrame) => void
  const frames: WireFrame[] = []
  const link: wire.WireSession = {
    closed: new Promise(() => {}), close() {},
    send(frame) { frames.push(frame as WireFrame) }
  }
  const connect = vi.spyOn(wire, 'connectUnix').mockImplementation(async (_, endpoint) => {
    receive = frame => endpoint.onMessage(frame, link)
    return link
  })
  const events: SessionEvent[] = []
  const sessions = new Sessions(new LocalEngine(undefined, 'desktop'), event => events.push(event))
  try {
    await sessions.connect()
    receive({ type: 'welcome', versions: wire.versions, version: wire.versions.max, host: wire.localHost })
    const subscriptions = () => frames.flatMap(f => f.type === 'command' && f.body.kind === 'subscribe' ? [f.body] : [])
    sessions.show('first')
    const traffic = frames.length
    sessions.watchSessions(['first'])
    sessions.show(null)
    expect(sessions.showing('first')).toBe(false)
    sessions.show('first')
    sessions.watchSessions(null)
    expect(frames).toHaveLength(traffic)
    const first = subscriptions()[1]
    expect(first.history).toBeDefined()
    expect(subscriptions()[0].history).toBeUndefined()
    const watermark = { ...first.cursor, generation: 1, seq: 12 }
    const page = { type: 'snapshot' as const, subscriptionId: first.subscriptionId, watermark, items: [] }
    const outputs = Array.from({ length: 152 }, (_, i) => ({ revision: 1, item: {
      kind: 'artifact' as const, value: { kind: 'output' as const, ref: 'log-' + i, artifactId: 'log-' + i, turnId: 't1', attemptId: 'a1' }
    } }))
    receive({ ...page, items: outputs.slice(0, 100), next: 'page-2' })
    expect(frames.at(-1)).toMatchObject({ type: 'snapshot.next', watermark })
    expect(events.some(e => e.kind === 'projection')).toBe(false)
    receive({ ...page, items: outputs.slice(100), next: null })
    expect(frames.filter(f => f.type === 'output.get')).toHaveLength(0)
    sessions.show('second')
    expect(frames.at(-2)).toMatchObject({ body: { kind: 'unsubscribe', subscriptionId: first.subscriptionId } })
    receive({ type: 'output', subscriptionId: first.subscriptionId, commandId: 'c', offset: 0, data: 'YQ==' })
    expect(events.some(e => e.kind === 'output')).toBe(false)
    sessions.show('first')
    const resumed = subscriptions().at(-1)!
    expect(resumed.subscriptionId).not.toBe(first.subscriptionId)
    expect(resumed.cursor).toEqual(watermark)
    expect(frames.filter(f => f.type === 'output.get')).toHaveLength(0)
    receive({ type: 'output', subscriptionId: resumed.subscriptionId, commandId: 'c', offset: 3, data: 'YQ==' })
    expect(frames.at(-1)).toMatchObject({ type: 'output.get', commandId: 'c', offset: 0, maxBytes: 3 })
    const request = frames.at(-1)!
    if (request.type !== 'output.get') throw Error()
    receive({ type: 'output', subscriptionId: resumed.subscriptionId, commandId:'c', offset:8, data:'YQ==' })
    receive({ type:'output.page', commandId:'c', offset:0, data:'YWJj', requestId:request.requestId, nextOffset:null })
    await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({ type:'output.get', offset:3, maxBytes:5 }))
    receive({ ...page, subscriptionId: resumed.subscriptionId, next: null })
    await expect(sessions.readOutput('first', 'log-0')).rejects.toThrow('当前会话无此命令')
    const overview = subscriptions()[0]
    receive({ ...page, subscriptionId: overview.subscriptionId, watermark: { ...watermark, stream: 'overview' }, next: null,
      items: [{ revision: 1, item: { kind: 'sessionSummary', value: { ...row, state: 'completed', failure: 'commandExecution · exit 1' } } }] })
    const restoredOverview = new Overview()
    restoredOverview.apply(events.at(-1)!)
    expect(restoredOverview.list()[0].failure).toBeUndefined()
    sessions.rendererReady()
    expect(frames.at(-3)).toMatchObject({ body: { kind: 'unsubscribe', subscriptionId: resumed.subscriptionId } })
    expect(frames.at(-2)).toMatchObject({ body: { kind: 'unsubscribe', subscriptionId: overview.subscriptionId } })
    expect(subscriptions().at(-1)?.cursor).toEqual(overview.cursor)
    sessions.show('first')
    expect(subscriptions().at(-1)?.cursor).toEqual(first.cursor)
    expect(connect).toHaveBeenCalledTimes(1)
    const restored = subscriptions().at(-1)!
    sessions.show(['first', 'second'])
    const second = subscriptions().at(-1)!
    expect(subscriptions().slice(-2)).toEqual([restored, second])
    sessions.show(['second', 'third'])
    expect(frames.at(-2)).toMatchObject({ body: { kind: 'unsubscribe', subscriptionId: restored.subscriptionId } })
    expect(subscriptions().at(-1)?.cursor.stream).toBe('session/third')
    receive({ type: 'output', subscriptionId: second.subscriptionId, commandId: 'b', offset: 0, data: 'Yg==' })
    expect(events.at(-1)).toMatchObject({ kind: 'output', session: 'second' })
    sessions.moreHistory('second', 'earlier')
    const expanded = subscriptions().at(-1)!
    expect(expanded).toMatchObject({ history: { from: 'earlier' }, cursor: { generation: 0, seq: 0 } })
    const before = events.length
    receive({ ...page, subscriptionId: expanded.subscriptionId, watermark: { ...watermark, stream: 'session/second' }, next: '100', earlier: 'first-turn' })
    receive({ type: 'output', subscriptionId: second.subscriptionId, commandId: 'b', offset: 1, data: 'Yg==' })
    expect(events).toHaveLength(before)
    receive({ ...page, subscriptionId: expanded.subscriptionId, watermark: { ...watermark, stream: 'session/second' }, next: null, earlier: 'first-turn' })
    expect(events.at(-1)).toMatchObject({ kind: 'projection', session: 'second', reset: true, earlier: 'first-turn' })
    sessions.show(null)
    expect(frames.at(-1)).toMatchObject({ body: { kind: 'unsubscribe', subscriptionId: expanded.subscriptionId } })
    sessions.showTree(['turn'])
    const branch = subscriptions().at(-1)!
    expect(branch.cursor.stream).toBe('agents/turn')
    const branchCursor = { ...branch.cursor, seq: 2, generation: 3 }
    receive({ ...page, subscriptionId: branch.subscriptionId, watermark: branchCursor, next: null })
    expect(events.at(-1)).toMatchObject({ kind: 'projection', agentTurn: 'turn', reset: true })
    sessions.showTree(false)
    expect(frames.at(-2)).toMatchObject({ body: { kind: 'unsubscribe' } })
    expect(frames.at(-1)).toMatchObject({ body: { kind: 'unsubscribe', subscriptionId: branch.subscriptionId } })
    sessions.showTree(true)
    expect(subscriptions().slice(-2).map(s => s.cursor)).toEqual([overview.cursor, branchCursor])

    sessions.watchSessions(['first'])
    sessions.show('first')
    sessions.show(null)
    sessions.showTree(false)
    for (const version of [1,2]) {
      const start = subscriptions().length
      sessions.rendererReady()
      const active = subscriptions().slice(start).filter(s=>s.cursor.stream==='session/first')
      expect(active).toHaveLength(1)
      receive({type:'block', subscriptionId:active[0].subscriptionId, block:{
        sessionId:'first',turnId:'t',messageId:'m',blockId:'b',kind:'text',mode:'replace',version,text:String(version)
      }})
      expect(sessions.turnBlocks('first','t').map(block => block.text)).toEqual([String(version)])
      const count=subscriptions().length
      sessions.show('first')
      expect(subscriptions()).toHaveLength(count)
    }
    sessions.watchSessions(null)
    expect(sessions.showing('first')).toBe(true)
  } finally {
    sessions.close()
    connect.mockRestore()
  }
})

it('keeps unconfirmed replies visible and folds consecutive approvals with their scope and source', () => {
  const result = {actorId:'cli',decidedAt:200,choice:{kind:'approve',scope:'once'}} as const
  expect(deliveryLabel(result,10199)).toBe('已批准，正在送达')
  expect(deliveryLabel(result,10200)).toBe('送达待确认')
  const items:Decision[] = ['cli','phone','mcp'].map((actorId,i) => ({
    requestId:String(i),attemptId:'a',turnId:'t',revision:1,requestedAt:1,risk:'normal',impact:'',
    prompt:{kind:'approval',text:'test '+i,sessionApproval:true},
    state:{status:'delivered',deliveredAt:210,result:{...result,actorId,choice:{kind:'approve',scope:i?'once':'session'}}}
  }))
  const html = () => renderToStaticMarkup(createElement(DecisionHistory,{items}))
  for(const part of ['批准了 3 次','命令行','手机','MCP','批准一次','批准本会话','test 2']) expect(html()).toContain(part)
  items.splice(1)
  expect(html()).toContain('已批准')
  items[0].state = {status:'void',reason:'expired'}
  expect(html()).toContain('请求已失效')
  items[0].prompt = {kind:'question',text:'继续？'}
  items[0].state = {status:'delivered',deliveredAt:211,result:{actorId:'desktop',decidedAt:210,choice:{kind:'reply',text:'继续测试'}}}
  for(const part of ['已回答','继续？','继续测试','本机桌面']) expect(html()).toContain(part)
})

it('expires quick replies after an answer, another message or a new operation and prefers the active plan', () => {
  const activity: TurnActivity = {steps:[],images:[],messages:[{id:'q',index:0,questions:[{options:['a','b']}]}]}
  expect(latestQuestion(activity,'q')).toBe(true)
  activity.messages[0].answered = true
  expect(latestQuestion(activity,'q')).toBe(false)
  activity.messages[0].answered = false
  activity.messages.push({id:'later',index:0})
  expect(latestQuestion(activity,'q')).toBe(false)
  activity.messages.pop()
  activity.steps.push({id:'c',kind:'tool',title:'pwd',status:'running',command:'pwd'})
  expect(latestQuestion(activity,'q')).toBe(false)
  expect(currentProgress(activity,undefined,undefined,false)).toBe('正在运行命令')
  activity.steps[0].status='success'
  expect(currentProgress(activity,'**正在检查分页滚动位置**。下一步。',undefined,false)).toBe('正在检查分页滚动位置。')
  for (const text of ['**A：成立。**下面是详情。','正在检查分页滚动位置。\n## 结果','正在检查分页滚动位置。\n| 项目 | 结果 |','正在检查分页滚动位置。'+'说明'.repeat(150)])
    expect(currentProgress(activity,text,undefined,false)).toBe('正在输出回答')
  activity.steps[0].title='检查当前目录'
  expect(currentProgress(activity,'A：成立。',undefined,false)).toBe('正在输出回答')
  activity.plan={steps:[{title:'核对',status:'in_progress'},{title:'整理',status:'in_progress'}],current:0}
  expect(currentProgress(activity,'正在检查。',undefined,false)).toBe('1/2 · 核对')
  expect(activityLabel({...row,activity:undefined,failure:'commandExecution · exit 1'})).toBe('正在执行')
})

it('keeps actionable turn failures and omits command exit codes', () => {
  const failed = { ...row, state:'failed' } as const
  expect(activityLabel({...failed,failure:'authentication_failed'})).toContain('登录已失效')
  expect(activityLabel({...failed,failure:'billing_error'})).toContain('额度不足')
  expect(activityLabel({...failed,failure:'exit-blocked'})).toContain('出口不符合限制')
  expect(activityLabel({...failed,failure:'provider-unavailable'})).toContain('执行端无法启动')
  expect(activityLabel({...failed,failure:'commandExecution · exit 1'})).toBe('执行失败')
  expect(activityLabel(failed)).toBe('执行失败')
})

it('keeps plan-only dialogue and centers long checklists at either end and in the middle', async()=>{
  const {dialogue, checklistRange}=await import('../src/ports')
  const session={nativeId:'sample',driver:'claude',origin:'tui',title:'',cwd:'sample',updatedAt:1,writer:null} as const
  const messages=[{role:'assistant' as const,text:'',meta:{steps:[{title:'scan',status:'in_progress' as const}]}}]
  expect((await dialogue(session,async()=>({kind:'detail',session,next:null,messages}))).messages).toEqual(messages)
  expect([0,5,11].map(i=>checklistRange(12,i))).toEqual([[0,5],[3,8],[7,12]])
  expect(checklistRange(8,3)).toEqual([0,8])
})
