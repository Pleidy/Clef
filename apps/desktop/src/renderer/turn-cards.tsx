import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight, Card, ChevronRight, CircleCheck, CircleX, CommandCard, CornerUpLeft, DiffCard, FileSearch, GitBranch,
  GitFork, LockKeyhole, StatusDot, Tag, useVisibleClock
} from '@clef/desktop-ui'
import type { SessionTurn, TurnChanges } from '@clef/contracts'
import type { CommandOutput, SessionRow, TurnActivity } from '../ports'
import { useTask } from './actions'
import { t } from './language'
import { checkLabel, mergeLabel } from './model'
import type { Selection } from './shell'
import { MergeTag } from './tree'

const Terminal = lazy(() => import('./terminal'))
type Step = TurnActivity['steps'][number]
const compactNumber = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })

export function tokens(count: number) {
  return compactNumber.format(count).toLowerCase() + ' tokens'
}

export function Time({ at }: { at?: number }) {
  return at != null && <time>{new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}</time>
}

function Duration({ step, live }: { step: Step; live: boolean }) {
  const ref = useRef<HTMLTimeElement>(null)
  const running = live && step.status === 'running' && step.startedAt != null
  const now = useVisibleClock(ref, running)
  if (step.startedAt == null || !running && step.endedAt == null) return null
  const ms = (step.endedAt ?? now) - step.startedAt
  const seconds = Math.floor(ms / 1000)
  return <time ref={ref}>{step.kind === 'agent' || seconds >= 60
    ? Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
    : ms < 1000 ? ms + ' ms' : Math.round(ms / 100) / 10 + ' s'}</time>
}

export function Agents({ agents, agentId, onExpand, live }: {
  agents: Step[]; live: boolean; agentId?: string; onExpand?(open: boolean): void
}) {
  const done = agents.filter(agent => agent.status === 'success').length
  const target = useRef<HTMLDetailsElement>(null)
  useEffect(() => { target.current?.scrollIntoView({ block: 'nearest' }) }, [agentId])
  useEffect(() => () => onExpand?.(false), [onExpand])
  return <details className="native-agents" open={!!agentId} onToggle={e => onExpand?.(e.currentTarget.open)}>
    <summary className="flex"><ChevronRight size={14}/><GitFork size={15}/>{t('原生代理', 'Native agents')}<Tag tone="count">{agents.length}</Tag>
      <Tag><LockKeyhole size={12}/>{t('仅可查看', 'View only')}</Tag><span className="stretch"/><small>{done}{t(' 个已完成', ' completed')}</small>
    </summary>
    {agents.map((agent, i) => <details className="agent-thread" key={agent.id} ref={agentId === agent.id ? target : null}
      open={agentId ? agentId === agent.id : i === 0}>
      <summary className="flex">
        <ChevronRight size={14}/><StatusDot state={agent.status === 'success' ? 'completed' : agent.status}/>
        <b className="clip" title={agent.title}>{agent.title}</b><LockKeyhole size={13}/><Duration step={agent} live={live}/>
        {agent.tokens != null && <small>·  {tokens(agent.tokens)}</small>}
        <span className="stretch"/>{agent.status === 'success' ? <small className="completed">{t('已完成', 'Done')}</small> :
          agent.status === 'failed' ? <small className="failed">{t('失败', 'Failed')}</small> : <small className="running">{t('运行中', 'Running')}</small>}
      </summary>
      {agent.prompt && <p>{agent.prompt}</p>}
      {agent.reads?.map(({ path, text }, index) => {
        const line = /^\s*(\d+)\s+([^\n]*)$/.exec(text.trimEnd())
        return <details key={index} className="cf-card cf-review agent-read" open>
          <summary><FileSearch size={16}/>{t('读取', 'Read')}<span className="cf-name cf-mono">{path}</span>
            {line && <small>{t('第 ' + line[1] + ' 行', 'Line ' + line[1])}</small>}<ChevronRight size={13}/></summary>
          <div className="cf-command">{line ? <><span>{line[1]}</span>   {line[2]}</> : text.trimEnd()}</div>
        </details>
      })}
      {agent.output && <p>{agent.output}</p>}
      {agent.status === 'failed' && <p className="failed">{agent.error ?? t('调用失败', 'Call failed')}</p>}
    </details>)}
  </details>
}

export function Command({ step, output, visible, expanded, load, live = false }: {
  load?(): Promise<void>
  step?: Step; live?: boolean; output?: CommandOutput; visible: boolean; expanded: boolean
}) {
  const [choice, set] = useState<boolean>()
  const open = choice ?? expanded
  const [error, fail] = useState('')
  return <div className={'du-step ' + (step?.status ?? '')}>
    <CommandCard title={step?.changes ? t('修改文件', 'Edit files') : step?.title ?? t('终端输出', 'Terminal output')} open={open} onToggle={e => {
        set(e.currentTarget.open)
        if (e.currentTarget.open && load) {
          fail('')
          void load().catch(() => fail(t('无法读取输出，请重新展开重试。','Could not read output. Reopen to retry.')))
        }
      }}
      meta={step && <><Duration step={step} live={live}/>{step.status === 'success' ? <CircleCheck size={14} className="completed" aria-label={t('完成', 'Done')}/> :
        step.status === 'failed' ? <CircleX size={14} className="failed" aria-label={t('失败', 'Failed')}/> : <StatusDot state="running"/>}</>}>
      {open && error && <span role="alert">{error}</span>}
      {open && (output ? visible && <Suspense><Terminal output={output} offset={output.offset}/></Suspense> : step?.changes?.map(f => f.path).join('\n') ?? step?.output)}
    </CommandCard>
    {step?.status === 'failed' && <div role="alert" className="du-step-error">
      {step.error ?? (step.exitCode != null ? t('退出码 ', 'Exit code ') + step.exitCode : t('调用失败', 'Call failed'))}
    </div>}
  </div>
}

export function Stats({ files }: { files: TurnChanges['files'] }) {
  const [added, removed] = files.reduce(([a, r], f) => [a + (f.additions ?? 0), r + (f.deletions ?? 0)], [0, 0])
  return <span className="file-totals">{added > 0 && <span className="completed">+{added}</span>}
    {removed > 0 && <span className="failed">−{removed}</span>}</span>
}

export function TurnDiff({ turn, visible, files, expanded, undo, review }: {
  undo?: () => void; review?: () => void
  turn: SessionTurn; visible: boolean; files: (TurnChanges['files'][number] & { diff?: string })[]; expanded: boolean
}) {
  const [all, showAll] = useState(false)
  const [open, set] = useState(() => new Set(expanded ? [0] : []))
  const [patches, load] = useState<string[]>()
  const { run, message } = useTask()
  const read = visible && !!open.size && !!turn.changes && !patches
  useEffect(() => {
    if (read) void run(async () => {
      const data = await window.clef.diff(turn.sessionId, turn.turnId)
      const parts = data.split(/^(?=diff --git )/m).filter(part => part.startsWith('diff --git '))
      const byHeader = new Map(parts.map(part => [part.split('\n', 1)[0], part]))
      load(files.map((file, i) => byHeader.get('diff --git a/' + (file.from ?? file.path) + ' b/' + file.path)
        ?? (parts.length === files.length ? parts[i] : '')))
    })
  }, [read])
  const name = (path: string) => path.split('/').at(-1) || path
  const names = Map.groupBy(files, file => name(file.path))
  const shown = expanded || all ? files : files.slice(0, 3)
  const cards = shown.map((file, i) => {
    const title = file.from ? file.from + ' → ' + file.path : file.path
    const short = names.get(name(file.path))!.length > 1 ? file.path : name(file.path)
    const label = file.from ? (name(file.from) === short ? title : name(file.from) + ' → ' + short) : short
    return <div key={file.path} title={title}><DiffCard title={expanded ? title : label}
      open={open.has(i)} patch={open.has(i) ? file.diff ?? patches?.[i] : undefined}
      onToggle={e => {
        const show = e.currentTarget.open
        set(old => {
          const next = new Set(old)
          if (show) next.add(i)
          else next.delete(i)
          return next
        })
      }} meta={file.additions === null ? t('二进制', 'Binary') : expanded ? <Stats files={[file]}/> : undefined}/>
      {open.has(i) && (file.additions === null || file.from && !file.additions && !file.deletions) &&
        <small>{file.additions === null ? t('二进制文件，无文本差异', 'No text diff for binary file') : title}</small>}
    </div>
  })
  return <>
    {expanded ? cards : <section className="turn-files">
      <header><span>{t('已修改 ' + files.length + ' 个文件', files.length + ' files changed')}</span>
        {undo && <button type="button" onClick={undo}>{t('撤销','Undo')}</button>}</header>
      {cards}
      {files.length > 3 && <button className="show-files" aria-expanded={all} onClick={() => {
        if (all) set(current => new Set([...current].filter(index => index < 3)))
        showAll(!all)
      }}>{all ? t('收起','Show less') : t('再显示 ' + (files.length - 3) + ' 个', 'Show ' + (files.length - 3) + ' more')}</button>}
      <footer><button onClick={review ?? (() => {
        showAll(true)
        set(open.size ? new Set<number>() : new Set(files.map((_, i) => i)))
      })}>{!review && open.size ? t('收起更改','Hide changes') : t('查看更改','View changes')}<Stats files={files}/></button></footer>
    </section>}
    {!!open.size && files.length > 0 && turn.checks === 'not-run' && <small>{t('本轮未运行验证','No checks ran for this turn')}</small>}
    {message && <output>{message}</output>}
  </>
}

export function Handoff({ master, run, navigate, turn, row }: Required<Selection> & { turn: SessionTurn; row: SessionRow }) {
  const files = turn.changes?.files
  return <Card className="cf-card handoff">
    <button className="flex" onClick={() => navigate({ panel: 'master', masterSessionId: master.id, runId: run.run })}>
      <CornerUpLeft size={15}/><b>{t('已回传主会话', 'Sent to master')}</b>·<span className="clip">{master.title}</span>
      <ChevronRight size={12}/>Run {run.number}<span className="stretch"/><Time at={turn.providerEndedAt}/><ArrowUpRight size={15}/>
    </button>
    {turn.result && <details><summary>{t('回传内容', 'View handoff')}</summary><p>{turn.result}</p></details>}
    <div className="flex">
      {row.branch && <><GitBranch size={14}/><span className="clip">{row.branch}</span></>}
      {files && <Stats files={files}/>}
      <span className="stretch"/>
      {turn.checks && turn.checks !== 'not-run' && <span className={turn.checks === 'passed' ? 'completed' : turn.checks === 'failed' ? 'failed' : ''}>{checkLabel(turn.checks)}</span>}
      {turn.merge === 'ready' ? <MergeTag/> : mergeLabel(turn.merge)}
    </div>
  </Card>
}
