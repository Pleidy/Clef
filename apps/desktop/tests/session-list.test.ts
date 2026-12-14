import { mkdirSync, mkdtempDisposableSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { SessionRow } from '../src/ports'
import { projectRepositories } from '../src/main/repositories'
import { Overview } from '../src/renderer/model'
import { navigationRoots } from '../src/renderer/tree'
import { effectiveSort, moveBeforeOrAfter, readView, sections, stamp, type Mode, type Sort } from '../src/renderer/session-list'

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
    row('linked', 1, { projectRoot: '/work/Clef', branch: 'fix', projectId: '/tmp/checkout', pending: 1 }),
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
  using temp = mkdtempDisposableSync('/tmp/clef-list-')
  const root = realpathSync(temp.path)
  for (const path of ['repo/.git', 'repo/sub', 'linked', 'other']) mkdirSync(join(root,path), { recursive:true })
  writeFileSync(join(root,'linked/.git'), 'gitdir: ../repo/.git/worktrees/linked\n')
  const projects = ['repo', 'repo/sub', 'linked', 'other', 'missing'].map(name => ({ name, projectId: join(root,name) }))
  const found = new Map(await projectRepositories(projects))
  expect(found.size).toBe(3)
  for (const project of projects.slice(0,3)) expect(found.get(project.projectId)).toBe(join(root,'repo'))
})
