import { describe, expect, it } from 'vitest'
import type { PhoneSummary } from '@clef/contracts'
import { empty, type Local, type Session } from '../src/tasks'
import { isExternal, isTemporary, canClassify, homeSections, groupHits, activityLabel, calendar, defaultView, effectiveSort, moveChat, rememberActivity, sessionList, type ListView } from '../src/session-list'

const now = new Date(2026, 11, 13, 0, 10)
const day = (offset = 0) => new Date(2026, 11, 13 - offset, 0, 5).getTime()
const chat = (session: string, patch: Partial<Session> = {}): Session => ({
  session, title: session, attempt: 'attempt-' + session, run: 'run', state: 'succeeded', provider: 'codex',
  projectId: 'a', ...patch,
})
function fixture(view: Partial<ListView> = {}): Local {
  const local = empty()
  local.catalog.projects = [{ id: 'a', name: 'Clef' }, { id: 'b', name: 'Clef' }]
  local.listView = { ...defaultView, ...view }
  return local
}
function show(local: Local, sessions: Session[], search = '', archived = false, decisions: PhoneSummary['decisions'] = []) {
  return sessionList(local, { type: 'phone.summary', sessions, decisions, more: false }, search, archived, now)
}
const names = (result: ReturnType<typeof show>) => result.groups.map(g => g.rows.map(item => item.title))

describe('手机会话列表', () => {
  it('keeps saved folds across search and reload', () => {
    const local = fixture()
    delete local.listView
    local.folders = { a: { collapsed: true }, b: { pinned: true, name: '项目乙' } }
    local.chats = { old: { archived: true }, new: { name: '旧覆盖' }, moved: { folder: 'b' } }
    const sessions = [chat('new',{title:'联调'}), chat('old'), chat('moved')]
    expect(show(local, sessions).groups.map(g => [g.name, g.collapsed])).toEqual([['项目乙', false], ['Clef', false]])
    local.folded=['project/a']
    const inDrawer = (q: string) => show(local,sessions,q)
    expect(inDrawer('').groups[1].collapsed).toBe(true)
    expect(inDrawer(' 联调 ').groups[0].collapsed).toBe(false)
    expect(inDrawer('').groups[1].collapsed).toBe(true)
    expect(show(JSON.parse(JSON.stringify(local)), sessions).groups[1].collapsed).toBe(true)
    expect(local.folders.a.collapsed).toBe(true)
    expect(names(show(local, sessions, '项目乙'))).toEqual([['moved']])
    expect(names(show(local, sessions, '', true))).toEqual([['old']])
  })
  it('separates pinned sessions, aggregates child activity and hides children of archived chats', () => {
    const local = fixture({ mode: 'status' })
    local.chats = { pin: { pinned: true }, gone: { archived: true } }
    const data = [chat('pin'), chat('parent'), chat('child', { parentSessionId: 'parent', state: 'running', startedAt: day() }),
      chat('wait'), chat('gone'), chat('orphan', { parentSessionId: 'gone' })]
    const result = show(local, data, '', false, [{ sessionId:'wait', decision:{requestId:'q',attemptId:'attempt-wait',turnId:'t',revision:1,
      prompt:{kind:'question',text:'选择范围',options:[]},state:{status:'pending'},impact:'',risk:'normal',requestedAt:1} }])
    expect(result.groups.map(g => g.name)).toEqual(['置顶', '进行中', '待处理'])
    expect(names(result)).toEqual([['pin'], ['parent'], ['wait']])
    expect(result.groups[1].rows[0].at).toBe(day())
    expect(result.counts.get('a')).toBe(3)
  })
  it('filters pending, active and ended conversations and names the running step',()=>{
    const local=fixture()
    const sessions=[chat('fail',{state:'failed'}),chat('busy',{state:'running',activity:'commandExecution'}),chat('done')]
    const list=(filter:'需要你'|'进行中'|'已结束')=>sessionList(local,{type:'phone.summary',sessions,decisions:[],more:false},'',false,now,filter)
    expect(names(list('需要你'))).toEqual([['fail']])
    expect(names(list('进行中'))).toEqual([['busy']])
    expect(activityLabel(list('进行中').groups[0].rows[0])).toBe('正在运行命令')
    expect(names(list('已结束'))).toEqual([['done']])
  })
  it('uses local calendar boundaries across a year change and never fabricates missing dates', () => {
    expect([0, 1, 2, 6, 7, 29, 30].map(i => calendar(day(i), now).period)).toEqual([0, 1, 2, 2, 3, 3, 4])
    expect(calendar(day(1), now).stamp).toBe('00:05')
    expect(calendar(new Date(2025, 11, 31, 23, 59).getTime(), new Date(2026, 0, 1)).period).toBe(1)
    expect(calendar(0, now)).toEqual({ period: 5, stamp: '' })
    const local = fixture({ mode: 'time' })
    expect(rememberActivity(local, 'a', day(1))).toBe(true)
    expect(rememberActivity(local, 'a', day(3))).toBe(false)
    const data = [chat('a'), chat('b', { startedAt: day(10), endedAt: day() }), chat('c')]
    const result = show(local, data)
    expect(result.groups.map(g => g.name)).toEqual(['今天', '昨天', '时间未知'])
    expect(names(result)).toEqual([['b'], ['a'], ['c']])
  })
  it('keeps the previous order when switching out of a fixed sort and sorts by the displayed name', () => {
    const local = fixture({ mode: 'none', sort: 'title' })
    local.chats = { b: { name: '项目10' }, a: { name: '项目2' }, c: { name: '项目3' } }
    const data = [chat('a', { title:'项目2', startedAt: day() }), chat('c',{title:'项目3'}), chat('b', { title:'项目10', startedAt: day(2) })]
    expect(names(show(local, data))).toEqual([['项目2', '项目3', '项目10']])
    const view = local.listView!
    for (const mode of ['time', 'status'] as const) {
      view.mode = mode
      expect(effectiveSort(view)).toBe('updated')
      expect(show(local, data).groups.flatMap(g => g.rows.map(c => c.row.session))).toEqual(['a', 'b', 'c'])
    }
    view.mode = 'none'
    expect(effectiveSort(view)).toBe('title')
    view.sort = 'created'
    expect(names(show(local, data))).toEqual([['项目10', '项目3', '项目2']])
    view.sort = 'updated'
    expect(show(local, data).hint).toContain('时间未知')
  })
  it('keeps similarly named projects distinct and discloses the original-project repository fallback', () => {
    const local = fixture({ mode: 'repo' })
    local.chats = { first: { folder: 'b' } }
    const data = [chat('first'), chat('second', { projectId: 'b', isolation: 'worktree' }), chat('temp', { projectId: undefined })]
    const result = show(local, data)
    expect(result.hint).toContain('缺少仓库信息')
    expect(result.groups.map(g => g.key)).toEqual(['repo/project/', 'repo/project/b', 'repo/project/a'])
    local.listView!.mode = 'environment'
    expect(show(local, data).groups.map(g => g.name)).toEqual(['本机', '工作树', '临时工作区'])
  })
  it('reorders within a group, preserving filtered rows and saved order after reload', () => {
    const original = ['a', 'x', 'b', 'c']
    expect(moveChat(original, ['a', 'b', 'c'], 'a', 'x')).toBe(original)
    const order = moveChat(original, ['a', 'b', 'c'], 'a', 'c')
    expect(order).toEqual(['b', 'x', 'c', 'a'])
    expect(moveChat(order, ['b', 'c', 'a'], 'a', 'b')).toEqual(original)
    const local = fixture({ mode: 'none', order })
    expect(names(show(JSON.parse(JSON.stringify(local)), [...original, 'fresh'].map(id => chat(id))))).toEqual([['fresh', ...order]])
  })
})

it('only shows the supplied external master status',()=>{
  for(const [state,label] of [[undefined,''],['running','进行中'],['stopped','已停止'],['succeeded','已完成']] as const){
    const [item]=show(fixture(),[chat('master',{external:true,state})]).groups[0].rows
    expect(activityLabel(item)).toBe(label)
  }
})

it('keeps interleaved search snippets under one session in result order',()=>{
  const hits=['a','b','a','a','a'].map((sessionId,i)=>({sessionId,turnId:String(i),source:'prompt' as const,
    line:1,column:1,before:'',match:'match',after:''}))
  expect([...groupHits(hits)]).toEqual([['a',[hits[0],hits[2],hits[3],hits[4]]],['b',[hits[1]]]])
})

it('collapses only groups with more than three unpinned rows and excludes discovered chats from moves',()=>{
  const local=fixture()
  local.chats={pin:{pinned:true}}
  const rows=['pin','a','b','c','d'].map(id=>chat(id))
  const external=chat('x',{external:true,discovered:true})
  const groups=show(local,[...rows,external]).groups
  expect(homeSections(groups,'project').map(g=>[g.key,g.rows.length,g.collapsed])).toEqual([
    ['pins',1,false],['project/a',4,true],['external',1,false],
  ])
  expect(homeSections(show(local,rows.slice(0,4)).groups,'project').some(g=>g.collapsed)).toBe(false)
  expect(homeSections(groups,'project',false).some(g=>g.collapsed)).toBe(false)
  expect(homeSections(groups,'none').some(g=>g.collapsed)).toBe(false)
  expect(canClassify(external)).toBe(false)
  expect(canClassify(rows[0])).toBe(true)
})

it('collects idle chats after 24 hours before collapsing groups and expands the full idle list',()=>{
  const local=fixture()
  local.chats={pin:{pinned:true}}
  const cutoff=now.getTime()-24*60*60*1000
  const {groups}=show(local,[
    chat('pin'),chat('running',{state:'running'}),chat('waiting',{state:'failed'}),
    chat('recent',{updatedAt:cutoff+1}),chat('day',{updatedAt:cutoff}),
    chat('old',{updatedAt:day(2),projectId:'b'}),chat('unknown',{projectId:'b'}),
  ])
  expect(homeSections(groups,'project').map(g=>g.key)).toEqual(['pins','project/a','project/b'])
  const sections=homeSections(groups,'project',true,now)
  expect(sections.map(g=>[g.key,g.collapsed])).toEqual([['pins',false],['project/a',false],['idle',true]])
  expect(sections[1].rows.map(r=>r.title).sort()).toEqual(['recent','running','waiting'])
  const [idle]=homeSections(sections.filter(g=>g.key==='idle'),'project',false)
  expect(idle.collapsed).toBe(false)
  expect(idle.rows.map(r=>r.title).sort()).toEqual(['day','old','unknown'])
})

it('shows recent completed chats inline with a single idle summary in status mode',()=>{
  const recent=['a','b','c','d','e']
  const {groups}=show(fixture({mode:'status'}),[
    ...recent.map(id=>chat(id,{updatedAt:day()})),chat('old',{updatedAt:day(2)}),chat('undated'),
  ])
  const sections=homeSections(groups,'status',true,now)
  expect(sections.map(g=>[g.name,g.collapsed])).toEqual([['',false],['空闲',true]])
  expect(sections[0].rows.map(r=>r.title).sort()).toEqual(recent)
  expect(sections[1].key).toBe('idle')
  expect(sections[1].rows.map(r=>r.title)).toEqual(['old','undated'])
  expect(homeSections(groups,'status').map(g=>[g.name,g.collapsed])).toEqual([['空闲',true]])
})

it('keeps today expanded in time mode and collects older idle rows last',()=>{
  const {groups}=show(fixture({mode:'time'}),[
    ...['a','b','c','d'].map(id=>chat(id,{updatedAt:day()})),chat('older',{updatedAt:day(2)}),
  ])
  const sections=homeSections(groups,'time',true,now)
  expect(sections.map(g=>[g.key,g.rows.length,g.collapsed])).toEqual([['time/今天',4,false],['idle',1,true]])
  expect(sections[1].rows[0].title).toBe('older')
})

it('counts both linked and discovered sessions in the external list',()=>{
  const sessions=[chat('linked',{external:true}),chat('found',{discovered:true}),chat('regular')]
  expect(sessions.filter(isExternal).map(s=>s.session)).toEqual(['linked','found'])
})

it('uses the explicit temporary flag first and excludes non-workspace chats on older engines',()=>{
  const local=fixture({mode:'environment'})
  const rows=[
    chat('new',{projectId:'a',temporary:true}),chat('normal',{projectId:undefined,temporary:false}),
    chat('legacy',{projectId:undefined}),chat('external',{projectId:undefined,external:true}),
    chat('worktree',{projectId:undefined,isolation:'worktree'}),chat('project'),
  ]
  const {groups}=show(local,rows)
  expect(groups.find(g=>g.name==='临时工作区')!.rows.map(r=>r.title)).toEqual(['legacy','new'])
  const legacy=groups.flatMap(g=>g.rows).find(r=>r.title==='legacy')!
  expect(isTemporary({...legacy,direct:{id:'local',modelId:'svc',title:'chat',preview:'',messageCount:0,updatedAt:0,pinned:false,archived:false}})).toBe(false)
})
