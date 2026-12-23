import { summary as cleanSummary } from './language'
import { useEffect, useRef, useState } from 'react'
import type { Submission } from '@clef/desktop-ui'
import type { TaskRoute, SessionRow, TaskSetup } from '../ports'
import { admin } from './actions'
import { resolveDelegation } from './delegation'
import { stateLabel, t } from './language'
import { activityLabel, checkLabel, states, status, turnStatus } from './model'
import { useInfo } from './master-run'
import { act, type OpenTask } from './task'

type Job = { includeUpstream?: boolean; taskId: string; prompt: string; dependsOn: string[] }
type Parent = { runId: string; sessionId: string; attemptId: string }
type Plan = { jobs: Job[]; provider: string; project: string; approve(jobs?: Job[]): void }

export function delegationHint(routes: TaskRoute[], prompt: string, target: string) {
  const intent = resolveDelegation(prompt, routes, target)
  if (!intent?.route) return
  const { route: r, preset: p, profile: name } = intent
  if (!p && !name) return
  return <div className="delegate-hint" role="status">{p ? <>
    <b>{t('子会话','Child')}　{r.name} · {p.alias}</b>
    <span>{[p.model, p.effort, p.permissionMode].filter(Boolean).join(' · ')}</span></> :
    t('找不到快捷配置，请核对名称。','Unknown profile. Check its name.')}</div>
}

export function useDelegation(sessions?: SessionRow[]) {
  const [plan, set] = useState<Plan>()
  const busy = useRef(false)
  useEffect(() => () => { plan?.approve() }, [plan?.approve])
  async function delegate(message: Submission, setup: TaskSetup, target: string, project: string | undefined, parent: () => Promise<Parent>) {
    const {worker}=message
    const intent = resolveDelegation(message.prompt, setup.routes, target)
    if(worker&&(!intent||intent.profile||intent.count!==1||intent.route?.id!==worker.routeId||intent.route.route.kind!=='native'))
      throw Error(t('请保留原派发指令，或先移除子会话配置。','Keep the delegation prefix or remove the worker settings first.'))
    if (!intent) return false
    if (message.mode !== 'send') throw new Error(t('当前会话忙碌，请在本轮结束后发送派发指令。','Send delegation requests when this turn finishes.'))
    if (busy.current) throw new Error(t('请先确认当前的派发方案', 'Confirm the pending proposal first'))
    const { route, profile: name, preset } = intent
    if (!route) throw new Error(t('请明确子会话的执行端，可选 ', 'Choose one provider for the child session · ') + setup.routes.map(p => '@' + p.name).join('、'))
    if (name && !preset) throw new Error(t('找不到快捷配置，请核对名称。','Unknown profile. Check its name.'))
    if (!name && intent.provider && sessions?.some(row => !row.reused && row.title.toLowerCase() === intent.provider.toLowerCase()))
      throw new Error(t('已有同名会话。请打开原会话，或用不同的执行端 ID 明确指定新任务。','A session has this name. Open it or specify a unique provider ID.'))
    if (!intent.jobs[0]) throw new Error(t('要让子会话处理什么？', 'What should the child session do?'))
    const multiple = intent.count !== 1
    if (multiple && (!project || intent.count < 2 || intent.count > 10 || intent.jobs.length !== intent.count))
      throw new Error(t('请先选择 Git 项目，并逐项说明每个子会话的分工（2–10 项）。', 'Select a Git project and specify 2–10 individual tasks.'))
    const id = message.operationId ?? crypto.randomUUID()
    let jobs = intent.jobs.map((prompt, i): Job => ({ taskId: id + '-' + i, prompt, dependsOn: [] }))
    busy.current = true
    try {
      if (route.route.kind !== 'direct') {
        const inspection = await admin({ kind:'inspect', driver:route.route.driver }, 'inspection')
        if (!inspection.installed) throw new Error(t('执行端不可用，请在设置中检查或选择其他执行端。','Provider unavailable. Check settings or select another provider.'))
      }
      if (route.route.kind !== 'native') {
        const available = route.groups ? route.groups.find(g => !preset?.serviceId || g.serviceId === preset.serviceId)?.hasKey :
          (await admin({ kind:'list' }, 'list')).routes.find(v => v.routeId === route.id)?.hasCredential
        if (!available)
          throw new Error(t('请先在设置中配置此执行端的密钥。','Configure provider credentials in Settings first.'))
      }
      if(worker){
        const catalog=await window.clef.taskModels(route.id)
        if(!catalog.some(m=>!m.builtin&&m.id===worker.model&&m.efforts.includes(worker.effort)))
          throw Error(t('模型或档位已不可用，请重新选择。','Model or effort no longer available.'))
      }
      if (multiple||worker) {
        const reviewed = await new Promise<Job[] | undefined>(approve => set({ jobs, provider: worker?[route.name,worker.model,worker.effort].join(' · '):route.name, project: setup.worktreeRoot || project! + "/.clef/worktrees", approve }))
        set(undefined)
        if (!reviewed) throw new Error(t('已取消，草稿已保留。', 'Cancelled. Draft retained.'))
        jobs = reviewed
      }
      const { runId, sessionId, attemptId } = await parent()
      const context = { masterSessionId: sessionId, operationId: 'delegate/' + id, batchAttachments: jobs.map(() => message.attachments.map(a => a.id)) }
      const tasks = jobs.map(job => ({ ...job, label: job.prompt.slice(0, 48),
        prompt: [job.prompt, ...message.references.map(path => '@' + path)].join('\n'),
        projectId: project || undefined, parentAttemptId: attemptId, execution: worker?{routeId:route.id,model:worker.model,effort:worker.effort}:{ routeId: route.id, profile: name ? preset?.id : undefined },
        isolation: project ? 'worktree' as const : 'auto' as const }))
      if (multiple) await act({ kind: 'batch', runId, tasks }, context)
      else await act({ kind: 'dispatch', runId, ...tasks[0], attachments: context.batchAttachments[0] }, context)
      return true
    } finally { busy.current = false }
  }
  const proposal = plan && <section className="proposal" aria-label={t('派发方案','Delegation proposal')}>
    <strong>{t('确认分工','Review tasks')} · {plan.provider}</strong>
    <p>{t('每项独立工作树，分别计量，使用执行端现有额度。合并另行确认。','Separate worktrees and usage per task. Provider quotas apply. Merge separately.')}</p>
    <small>{plan.project}/</small>
    {plan.jobs.map((job, i) => <div key={job.taskId}>
      <input value={job.prompt} aria-label={t('任务','Task') + (i + 1)} onChange={e => set({ ...plan, jobs: plan.jobs.map(v => v === job ? { ...v, prompt: e.target.value } : v) })}/>
      {plan.jobs.slice(0, i).map(prev => <label key={prev.taskId}><input type="checkbox" checked={job.dependsOn.includes(prev.taskId)}
        onChange={e => set({ ...plan, jobs: plan.jobs.map(v => v === job ? { ...v, dependsOn: e.target.checked ?
          [...v.dependsOn, prev.taskId] : v.dependsOn.filter(id => id !== prev.taskId) } : v) })}/>{t('依赖','After')} {prev.prompt}</label>)}
      {!!job.dependsOn.length && <label><input type="checkbox" checked={job.includeUpstream !== false}
        onChange={e => set({ ...plan, jobs: plan.jobs.map(v => v === job ? { ...v, includeUpstream: e.target.checked } : v) })}/>
        {t('带上上游结论和改动文件','Include upstream results and changed files')}</label>}
    </div>)}
    <button onClick={() => plan.approve()}>{t('取消','Cancel')}</button>
    <button disabled={plan.jobs.some(j => !j.prompt.trim())} onClick={() => plan.approve(plan.jobs)}>{t('确认派发','Confirm delegation')}</button>
  </section>
  return { proposal, delegate }
}

export function ChildResult({ row, open }: { row: SessionRow; open: OpenTask }) {
  const [expanded, expand] = useState(false)
  const { detail, error } = useInfo(row, expanded || !!row.checks)
  const phase = status(row.state)
  return <details className="child-result" onToggle={e => expand(e.currentTarget.open)}><summary>{row.provider} · {row.title} · {row.checks && detail ? checkLabel(turnStatus(row, detail).status, true) : stateLabel(phase, states[phase])}</summary>
    {detail ? detail.info.turns.map(entry =>
      <div key={entry.turnId} style={{ whiteSpace:'pre-wrap', overflowWrap:'anywhere' }}>
        {!!entry.input && <p>{entry.input}</p>}
        <p title={row.failure}>{cleanSummary(entry.outcome?.summary || (entry.turnId === row.turnId ? row.failure || activityLabel(row) : ''))}</p>
      </div>) : <p>{row.activity ? activityLabel(row) : row.failure && cleanSummary(row.failure) || t('正在加载…','Loading…')}</p>}
    {error && <p>{t('读取失败，请打开子会话重试','Could not load history. Open the session to retry.')}</p>}
    <small>{row.branch}</small>
    <button onClick={() => open(row.run, row.session)}>{t('查看子会话','View session')}</button></details>
}
