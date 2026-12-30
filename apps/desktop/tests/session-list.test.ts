import { mkdirSync, mkdtempDisposableSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { reminderId, type DesktopNotice, type QuickNotice } from '@clef/contracts'
import { quickKey } from '../src/ports'
import { collectNeeds } from '../src/needs'
import type { SessionRow } from '../src/ports'
import { projectRepositories } from '../src/main/repositories'
import { Overview } from '../src/renderer/model'
import { liveSessions, navigationRoots } from '../src/renderer/tree'
import { heldSections, effectiveSort, moveBeforeOrAfter, readView, sections, stamp, type Mode, type Sort } from '../src/renderer/session-list'

const now = new Date(2026, 11, 13, 0, 15)
function at(days: number) { return new Date(2026, 11, 13 - days, 0, 8).getTime() }
function row(id: string, days = 0, patch: Partial<SessionRow> = {}): SessionRow {
  return { run: id, provider: 'codex', state: 'completed', title: id, session: id, attempt: id, origin: 'main',
    projectId: '/work/Clef', turnId: id, pending: 0, checkpoint: 'none', merge: 'unavailable', updatedAt: at(days), ...patch }
}
const roots = (rows: SessionRow[]) => navigationRoots(new Overview().tree(rows))
const view = (mode: Mode, sort: Sort = 'manual') => ({ mode, sort, folded: [], order: [] })
const repos = new Map([['/work/Clef', '/work'], ['/work/Other', '/work']])

it('groups by the local calendar once per day range and keeps pinned chats separate', () => {
  const chats = roots([0, 1, 2, 6, 7, 29, 30, 60].map(n => row(String(n), n)).reverse())
  const result = sections(chats, view('time', 'title'), { '60': { pinned: true } }, repos, now)
  expect(result.pins.map(r => r.id)).toEqual(['60'])
  expect(result.groups.map(([key, group]) => [key, group.map(r => r.id)])).toEqual([
    ['today', ['0']], ['yesterday', ['1']], ['week', ['2', '6']], ['month', ['7', '29']], ['older', ['30']]
  ])
  expect(stamp(at(0), now, false)).toBe('7 分钟')
  expect(stamp(at(1), now, true)).toBe('00:08')
  expect(stamp(at(2), now, true)).toBe('12月11日')
  expect(stamp(new Date(2026, 11, 12, 23, 59).getTime(), now, false)).toBe('昨天')
})

it('uses current workspaces, shared Git roots and activity without duplicating active chats', () => {
  const list = roots([row('active', 0, { state: 'running' }),
    row('linked', 1, { projectRoot: '/work/Clef', branch: 'fix', projectId: '/tmp/checkout', state: 'waiting', pending: 1 }),
    row('sibling', 2, { projectId: '/work/Other' }), row('temp', 3, { projectId: '/data/scratch/a' }),
    row('hidden')])
  const groups = (mode: Mode) => sections(list, view(mode), { hidden: { archived: true } }, repos, now)
    .groups.map(([key, items]) => [key, items.map(item => item.id)])
  expect(groups('project')).toEqual([['/work/Clef', ['active','linked']], ['/work/Other',['sibling']], ['', ['temp']]])
  expect(groups('repo')).toEqual([['/work', ['active','linked','sibling']], ['', ['temp']]])
  expect(groups('environment')).toEqual([['local',['active','sibling']], ['worktree',['linked']], ['temporary',['temp']]])
  expect(groups('status')).toEqual([['running',['active']], ['waiting',['linked']], ['idle',['sibling','temp']]])
  expect(groups('none')).toEqual([['', ['active','linked','sibling','temp']]])
})

it('keeps manual order and sort preference across fixed groups, and creation order across follow-ups', () => {
  const list = roots([row('C', 0), row('A', 2), row('B', 1)])
  const pref = { ...view('none'), order: moveBeforeOrAfter(['A', 'B', 'C'], 'A', 'C') }
  expect(pref.order).toEqual(['B', 'C', 'A'])
  const ids = (sort: Sort) => sections(list, { ...pref, sort }, {}, repos, now).groups[0][1].map(i => i.id)
  expect(ids('manual')).toEqual(pref.order)
  expect(ids('updated')).toEqual(['C', 'B', 'A'])
  expect(ids('created')).toEqual(['B', 'A', 'C'])
  expect(ids('title')).toEqual(['A', 'B', 'C'])
  for (const mode of ['status', 'time'] as const) expect(effectiveSort({ ...pref, mode })).toBe('updated')
  expect(effectiveSort(pref)).toBe('manual')
  expect(readView(JSON.stringify(pref))).toEqual(pref)
  expect(readView('null')).toEqual(view('project'))
  expect(readView('bad')).toEqual(view('project'))
  expect(readView('{"order":["a",3,"a"],"mode":"gone"}')).toEqual({ ...view('project'), order:['a'] })
})

it('finds a common repository for subprojects and linked worktrees without grouping non-repositories', async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), 'clef-list-'))
  const root = realpathSync(temp.path)
  for (const path of ['repo/.git', 'repo/sub', 'linked', 'other']) mkdirSync(join(root,path), { recursive:true })
  writeFileSync(join(root,'linked/.git'), 'gitdir: ../repo/.git/worktrees/linked\n')
  const projects = ['repo', 'repo/sub', 'linked', 'other', 'missing'].map(name => ({ name, projectId: join(root,name) }))
  const found = new Map(await projectRepositories(projects))
  expect(found.size).toBe(3)
  for (const project of projects.slice(0,3)) expect(found.get(project.projectId)).toBe(join(root,'repo'))
})

it('groups only blocking requests under waiting', () => {
  const chats = roots([row('approval', 0, { state: 'waiting', pending: 1 }),
    // The desktop normally projects an interrupted turn as unknown or failed.
    row('interrupted', 0, { state: 'interrupted' as SessionRow['state'] }), row('unknown', 0, { state: 'unknown' }),
    row('ready', 0, { merge: 'ready' }), row('conflict', 0, { merge: 'conflict' }),
    row('failed', 0, { state: 'failed' }), row('quick', 0, { state: 'running' })])
  const grouped = new Map(sections(chats, view('status'), {}, repos, now).groups)
  expect(grouped.get('waiting')?.map(r => r.id)).toEqual(['approval'])
  expect(grouped.get('running')?.map(r => r.id)).toEqual(['quick'])
  expect(grouped.get('idle')?.map(r => r.id).sort()).toEqual(['conflict', 'failed', 'interrupted', 'ready', 'unknown'])
})

it('keeps unread outcomes, escalations and worktree actions out of the inbox', () => {
  const activity = (kind: string, summary: string) => ({ delivery: { payload: { kind }, summary } } as DesktopNotice)
  const merge = { decision: { state: { status: 'pending' }, prompt: { kind: 'worktree' } } } as DesktopNotice
  const notices = [activity('failed', 'stopped'), activity('failed', 'timeout'), activity('completed', 'done'),
    activity('escalation', 'review'), merge]
  expect(collectNeeds(notices, [])).toEqual({ count: 0, pending: [], quickReplies: [] })
})

it('only counts open session questions, forms, approvals and active quick questions', () => {
  const decision = (kind: 'question' | 'form' | 'approval', requestedAt: number, status = 'pending') => ({
    decision: { requestId: kind, attemptId: 'a', revision: 1, prompt: { kind }, requestedAt, state: { status } },
  } as DesktopNotice)
  const approval = decision('approval', 3)
  const form = decision('form', 1)
  const question = decision('question', 2)
  const notices = [form, approval, question, ...['decided', 'delivered', 'void'].map(status => decision('question', 4, status))]
  const quick = [{ id: 'q' } as QuickNotice]
  expect(collectNeeds(notices, quick)).toEqual({ count: 4, pending: [approval, question, form], quickReplies: quick })
  const noted = [reminderId(approval.decision!), reminderId(question.decision!), quickKey('q')]
  expect(collectNeeds(notices, quick, noted)).toEqual({ count: 1, pending: [form], quickReplies: [] })
  expect(collectNeeds([], [])).toEqual({ count: 0, pending: [], quickReplies: [] })
})

it('keeps the hovered row in place while refreshing status and appending new chats', () => {
  const list = (rows: SessionRow[]) => sections(roots(rows), view('status','updated'), {}, repos, now)
  const before = list([row('one', 1), row('two', 2)])
  const next = list([row('one', 1), row('two', 0, { state:'running' }), row('new', 0)])
  const held = heldSections(before, next)
  expect(held.groups[0][1].map(r => [r.id, r.running])).toEqual([['one',false],['two',true]])
  expect(held.added.map(r => r.id)).toEqual(['new'])
  expect(next.groups[0][1][0].id).toBe('two')
})

it('keeps active children while hiding idle masters and gives manual names priority', () => {
  const model = new Overview()
  const children = ['one', 'two', 'three'].map((id, i) => {
    const masterSessionId = i === 2 ? 'local' : 'external'
    model.runs.set(JSON.stringify([masterSessionId,id]), { masterSessionId, run:id, total:1, completed:0,
      source: i === 2 ? 'Clef' : 'Claude Code' })
    return row(id, 0, { masterSessionId, state:'running' })
  })
  const rows = [...children, row('local')]
  const feed = [{session:'external',driver:'claude' as const,updatedAt:1,running:false},
    {session:'discovered',driver:'codex' as const,updatedAt:2,title:'发现的会话',running:true}]
  const ids=()=>liveSessions(model.tree(rows),rows,{},feed,new Set()).map(item=>item.id)
  expect(ids()).toEqual(['one','three','two'])
  Object.assign(rows.at(-1)!,{state:'running',activity:'waitingForAgents'})
  expect(ids()).toEqual(['one','three','two'])
  rows.at(-1)!.state='waiting'
  Object.assign(feed[0],{title:'原生标题',running:true})
  expect(liveSessions(model.tree(rows),rows,{},feed,new Set(['external']))[0].title).toBe('原生标题')
  const live = liveSessions(model.tree(rows), rows, { external:{name:'自定标题'} }, feed, new Set(['external','discovered']))
  expect(live.map(item => item.id)).toEqual(['external','local','discovered','one','three','two'])
  expect(live[0]).toMatchObject({title:'自定标题',waiting:0,route:{panel:'master',masterSessionId:'external'}})
  expect(live[1]).toMatchObject({waiting:1,route:{panel:'session',sessionId:'local'}})
  expect(live[2].route.externalTitle).toBe('发现的会话')
  expect(liveSessions(model.tree([]), [], { discovered:{archived:true} }, feed, new Set(['discovered']))).toEqual([])
})
