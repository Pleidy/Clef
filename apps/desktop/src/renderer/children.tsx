import { Descendants } from './subagents'
import { attentionFor } from '@clef/contracts'
import { Acknowledgement } from './Acknowledgement'
import { useNoted } from './list-sync'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, CircleCheck, CircleX, Clock, displayModel, GitFork, MessageSquareText, useVisibleClock } from '@clef/desktop-ui'
import type { NativeAgent } from '@clef/contracts'
import type { SessionRow, TaskInfo, TurnActivity } from '../ports'
import { checkLabel, turnStatus, retryLabel, type Master, type Overview, timing } from './model'
import { t, summary } from './language'
import { OpenBeside } from './alongside'
import { sessionRoute } from './tree'
import { useInfo } from './master-run'
import type { Selection } from './shell'
import { childNoted, childPhase, childState, childrenOf, duration, phases } from './child-model'

type Step = TurnActivity['steps'][number]
export type AgentRow = NativeAgent & { owner: SessionRow; step?: Step }
const positions = new Map<string, number>()

// Only subscribe to the current conversation's agent indexes. Read the larger
// activity archives only for turns that actually contain a native agent.
export function useSessionAgents(row: SessionRow, detail: TaskInfo | undefined, indexes: Overview['agents'] | undefined, visible: boolean) {
  const turns = detail?.info.turns.map(item => item.turnId) ?? [row.turnId]
  const key = JSON.stringify(turns)
  const [steps, set] = useState(new Map<string, Step[]>())
  useEffect(() => {
    if (!visible || !indexes) return
    void window.clef.showTree(turns)
    return () => { void window.clef.showTree([]) }
  }, [visible, indexes, key])
  const active = turns.filter(id => indexes?.get(id)?.size)
  const loaded = JSON.stringify(active)
  useEffect(() => {
    if (!visible || !detail) return
    const stop = active.map(id => window.clef.turnActivity(id, id === row.turnId && timing(row), activity =>
      set(last => new Map(last).set(id, activity.steps.filter(step => step.kind === 'agent')))))
    return () => stop.forEach(cancel => cancel())
  }, [visible, loaded, !!detail, row.turnId, row.state])
  const agents = new Map<string, AgentRow>()
  for (const id of active) for (const agent of indexes!.get(id)!.values()) {
    const step = steps.get(id)?.find(s => s.id === agent.agentId)
    agents.set(JSON.stringify([id, agent.agentId]), { ...agent, step, owner: row, title: step?.title || agent.title.split('/').filter(Boolean).at(-1) || agent.title })
  }
  return [...agents.values()]
}

export function ChildrenButton({ count, show, selected }: {
  count: number; show(): void; selected: boolean
}) {
  if (!count) return null
  return <button className="children-toggle" aria-pressed={selected} onClick={show}>
    <GitFork size={15}/>{t('子会话','Children')} {count}
  </button>
}

function Line({ title, provider, model, effort, result, state, start, end, live, ms, tokens, current, hint, onClick, children }: {
  state?: string; result?: string; title: string; provider: string; model?: string; effort?: string; start?: number; end?: number; live: boolean
  ms?: number | null; tokens?: number; current?: boolean; hint?: string; onClick(): void; children?: ReactNode
}) {
  const ref = useRef<HTMLTimeElement>(null)
  const now = useVisibleClock(ref, live && start != null)
  const clock = duration(start != null && (end != null || live) ? (end ?? now) - start : ms)
  const name = ({ codex: 'Codex', claude: 'Claude Code', opencode: 'OpenCode' } as Record<string, string>)[provider] || provider
  const config = [name, model && displayModel(model), effort].filter(Boolean).join(' · ')
  const exact = tokens == null ? t('未提供用量', 'No usage reported') : tokens.toLocaleString() + ' tokens'
  return <button aria-current={current} onClick={onClick} title={[title, result, config, hint, exact].filter(Boolean).join('\n')}>
    <span className="child-title clip"><i data-state={state}/>{title}</span><time ref={ref}><Clock size={11}/>{clock}</time>
    <span className="child-summary clip">{[result,config].filter(Boolean).join(' · ')}</span>
    {children}
  </button>
}

export function Child({ row, current, navigate, children }: {
  row: SessionRow; current?: string; navigate: Selection['navigate']; children?(visible: boolean, detail?: TaskInfo): ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [visible, set] = useState(false)
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => set(entry.isIntersecting))
    observer.observe(ref.current!)
    return () => observer.disconnect()
  }, [])
  const { detail } = useInfo(row, visible && !row.reused)
  const noted = useNoted()
  const stats = detail?.usage?.totals
  const execution = detail?.info.execution
  const result = row.failure || retryLabel(row.activity) || detail?.info.turns.find(v => v.turnId === row.turnId)?.outcome?.summary ||
    (row.checks && detail && checkLabel(turnStatus(row, detail).status, true))
  const seen = childNoted(row, noted)
  return <div className="child-line" data-noted={seen} ref={ref}>
    <Line title={summary(row.title)} state={childState(row)} result={!children && result ? summary(result) : undefined} provider={row.provider} model={row.model || execution?.model} effort={row.effort ?? execution?.effort}
      start={row.startedAt} end={row.providerEndedAt ?? (row.state === 'waiting' ? row.updatedAt : undefined)} live={timing(row) && row.state !== 'waiting'} ms={detail?.usage?.turns.find(v => v.turnId === row.turnId)?.durationMs}
      tokens={stats?.input != null && stats.output != null ? stats.input + stats.output : undefined}
      hint={row.failure || (row.state === 'stopped' ? t('已中断', 'Stopped') : undefined)}
      current={row.session === current} onClick={() => navigate(sessionRoute(row))}>
      {children?.(visible, detail)}
    </Line>
    {row.session !== current && <OpenBeside row={row}/>}
    <Descendants {...{row,navigate,visible}}/>
    {!children && !seen && <Acknowledgement id={attentionFor(row, noted).key}/>}
  </div>
}

export function RunChildren({ master, navigate, current, agents = [], agentId }: {
  master?: Master; navigate: Selection['navigate']; current?: string; agents?: AgentRow[]; agentId?: string
}) {
  const noted = useNoted()
  const key = master?.id ?? agents[0]?.owner.session
  const [folded, setFolded] = useState(() => new Set<string>(JSON.parse(sessionStorage.getItem('clef:child-folded') ?? '[]')))
  const completedOpen = !key || !folded.has(key)
  function toggleCompleted() {
    if (!key) return
    const next = new Set(folded)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    sessionStorage.setItem('clef:child-folded', JSON.stringify([...next].slice(-500)))
    setFolded(next)
  }
  const ref = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const panel = ref.current?.closest('.panel-body')
    if (!key || !panel) return
    panel.scrollTop = positions.get(key) ?? 0
    const save = () => positions.set(key, panel.scrollTop)
    panel.addEventListener('scroll', save)
    return () => panel.removeEventListener('scroll', save)
  }, [key])
  const labels = { failed: t('失败或中断','Failed or interrupted'), waiting: t('待处理','Needs attention'), running: t('进行中','Running'), completed: t('已完成','Completed') }
  const icons: Record<typeof phases[number], ReactNode> = {
    failed: <CircleX size={13}/>, waiting: <MessageSquareText size={13}/>, running: <i/>, completed: <CircleCheck size={13}/>
  }
  const groups = Map.groupBy<typeof phases[number], SessionRow | AgentRow>([...childrenOf(master), ...agents], childPhase)
  return <section ref={ref} className="run-children">
    {phases.map(phase => {
      const rows = groups.get(phase)
      if (!rows?.length) return null
      const count = phase === 'waiting' ? rows.filter(row => !childNoted(row, noted)).length : rows.length
      const heading = <>{icons[phase]}{labels[phase]} <span>{count}</span></>
      return <div key={phase} className={'child-group phase-' + phase}>
        <h3>{phase === 'completed' ?
          <button aria-expanded={completedOpen} onClick={toggleCompleted}>
            {heading}<ChevronRight size={13} aria-hidden="true"/>
          </button> : heading}</h3>
        {(phase !== 'completed' || completedOpen) && rows.map(row => 'session' in row ? <Child key={row.session} row={row} current={current} navigate={navigate}/> :
          <div key={JSON.stringify([row.turnId, row.agentId])} className="child-line" data-noted={childNoted(row, noted)}>
            <Line title={row.title} provider={row.owner.provider} start={row.step?.startedAt} end={row.step?.endedAt}
              live={row.state === 'running'} tokens={row.step?.tokens} current={agentId === row.agentId}
              model={row.step?.model} effort={row.step?.effort} hint={t('原生代理 · 仅可查看','Native agent · View only')}
              onClick={() => navigate({ ...sessionRoute(row.owner), agentId: row.agentId, turnId: row.turnId })}/>
            <Acknowledgement id={attentionFor(row, noted).key}/>
          </div>)}
      </div>
    })}
  </section>
}
