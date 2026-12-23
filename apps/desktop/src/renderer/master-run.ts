import { childPhase } from './child-model'
import { attentionFor, reminderId } from '@clef/contracts'
import type { DesktopNotice, MergePreview, TurnChanges, UsageReport } from '@clef/contracts'
import type { SessionRow, TaskInfo } from '../ports'
import { useEffect, useState } from 'react'
import { t, stateLabel } from './language'
import { states, type Status, type TreeRun } from './model'

export function stateName(state: Status) {
  return stateLabel(state, states[state])
}

export function project(row: SessionRow) {
  return (row.projectRoot ?? row.projectId).split('/').at(-1)
}

export function time(at: number) {
  return new Date(at).toLocaleTimeString(document.documentElement.lang, { hour: '2-digit', minute: '2-digit', hour12: false })
}

// A row may re-enter the viewport repeatedly when switching between groups.
const taskCache = new Map<string, {until:number;request:Promise<TaskInfo>}>()
function readTask(row:SessionRow) {
  const key=JSON.stringify([row.session,row.turnId,row.state,row.updatedAt])
  const cached=taskCache.get(key)
  if(cached&&cached.until>Date.now())return cached.request
  const request=window.clef.taskInfo(row.session)
  const complete=['completed','failed','stopped'].includes(row.state)
  taskCache.set(key,{until:Date.now()+(complete?30000:1000),request})
  if(taskCache.size>64)taskCache.delete(taskCache.keys().next().value!)
  void request.catch(()=>{if(taskCache.get(key)?.request===request)taskCache.delete(key)})
  return request
}

export function useInfo(row: SessionRow, visible: boolean) {
  const [detail, set] = useState<TaskInfo>()
  const [error, fail] = useState('')
  useEffect(() => {
    if (!visible) return
    let active = true
    void readTask(row).then(value => {
      if (active) { set(value); fail('') }
    }, () => { if (active) fail(t('无法读取会话详情，请检查引擎连接。', 'Cannot read session. Check the engine connection.')) })
    return () => { active = false }
  }, [row.session, row.turnId, row.state, visible])
  return { detail, error }
}

const formatter = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
export function tokens(value: number) { return formatter.format(value).toLowerCase() }

export function runUsage(run: TreeRun, turns: UsageReport['turns']) {
  const bySession = new Map<string, number>()
  const byProvider = new Map<string, number>()
  const members = new Set(run.rows.map(row => row.session))
  let total = 0
  for (const { runId, sessionId, routeId, input, output } of turns) {
    if (runId !== run.run || !members.has(sessionId) || input == null || output == null) continue
    const count = input + output
    bySession.set(sessionId, (bySession.get(sessionId) ?? 0) + count)
    byProvider.set(routeId, (byProvider.get(routeId) ?? 0) + count)
    total += count
  }
  return { bySession, byProvider, total: bySession.size ? tokens(total) + ' tokens' : undefined }
}

export type Need = { row: SessionRow; notice?: DesktopNotice; merge?: boolean; preview?: MergePreview }
export function runNeeds(run: TreeRun, notices: DesktopNotice[], noted: readonly string[] = []) {
  const requests: Need[] = []
  const merges: Need[] = []
  const byTurn = Map.groupBy(notices.filter(n => n.delivery.runId === run.run), n => n.turnId)
  for (const row of run.rows) {
    if (childPhase(row) === 'failed' || attentionFor(row, noted).phase !== 'waiting') continue
    const items = (byTurn.get(row.turnId) ?? []).filter(n => !n.decision || !noted.includes(reminderId(n.decision)))
    const decisions = items.filter(n => n.decision?.state.status === 'pending' && n.decision.prompt.kind !== 'worktree')
    for (const notice of decisions) requests.push({ row, notice })
    if (!decisions.length && row.state === 'waiting') {
      requests.push({ row })
    }
    if (row.merge === 'ready' && !row.reused) {
      const notice = items.find(n => n.decision?.prompt.kind === 'worktree')
      const prompt = notice?.decision?.prompt
      merges.push({ row, notice, merge: true, preview: prompt?.kind === 'worktree' ? prompt.preview : undefined })
    }
  }
  return { requests, merges }
}

// Worktree notices include the pending diff. Other completed checkpoints expose only their turn ID in overview.
export type RunFiles = Map<string, TurnChanges['files']>
export function useRunFiles(rows: SessionRow[], merges: Need[], visible: boolean) {
  const [checkpoints, set] = useState<RunFiles>(new Map())
  const files: RunFiles = new Map()
  for (const { row, preview } of merges) if (preview?.files) files.set(row.turnId, preview.files)
  const missing: string[] = []
  for (const { turnId, checkpoint } of rows) {
    if (checkpoint !== 'committed' || files.has(turnId)) continue
    const edits = checkpoints.get(turnId)
    if (edits) files.set(turnId, edits)
    else missing.push(turnId)
  }
  const key = JSON.stringify(missing)
  useEffect(() => {
    if (!visible || !missing.length) return
    let active = true
    void Promise.all(missing.map(async id => [id, await window.clef.turnFiles(id)] as const)).then(changes => {
      if (!active) return
      set(old => {
        const next = new Map(old)
        for (const [id, edits] of changes) if (edits) next.set(id, edits)
        return next
      })
    }, () => {})
    return () => { active = false }
  }, [key, visible])
  return files
}

// Dependencies refer to task IDs. A reused session keeps its own task and attempt in each Run.
export function dependencies(rows: SessionRow[]) {
  const tasks = new Map(rows.map(row => [row.taskId, row]))
  const levels = new Map<SessionRow, number>()
  const parents = (row: SessionRow) => (row.dependsOn ?? []).map(id => tasks.get(id)).filter(r => !!r)
  function level(row: SessionRow): number {
    if (!levels.has(row)) levels.set(row, Math.max(-1, ...parents(row).map(level)) + 1)
    return levels.get(row)!
  }
  return rows.map(row => {
    const before = parents(row)
    return { row, before, level: level(row), done: before.filter(r => r.state === 'completed').length }
  })
}
export type RunNode = ReturnType<typeof dependencies>[number]
