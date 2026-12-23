import { checkReason } from '../ports'
import { RichText } from './prompt'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight, Card, ChevronRight, CircleCheck, CircleX, CommandCard, CornerUpLeft, DiffCard, ExternalLink, FolderOpen, FileSearch, GitBranch,
  GitFork, LockKeyhole, StatusDot, Tag, useVisibleClock
} from '@clef/desktop-ui'
import type { SessionTurn, TurnChanges } from '@clef/contracts'
import type { CommandOutput, SessionRow, TaskInfo, TurnActivity } from '../ports'
import { turnFile } from './turn-files'
import { perform, useTask } from './actions'
import { t, summary as cleanSummary } from './language'
import { checkLabel, mergeLabel, turnStatus } from './model'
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
  const ms = step.startedAt != null && step.endedAt != null ? step.endedAt - step.startedAt
    : step.durationMs ?? (running ? now - step.startedAt! : null)
  if (ms == null) return null
  const seconds = Math.floor(ms / 1000)
  return <time ref={ref}>{step.kind === 'agent' || seconds >= 60
    ? Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
    : ms < 1000 ? ms + ' ms' : Math.round(ms / 100) / 10 + ' s'}</time>
}

export function Agents({ onLink, agents, agentId, onExpand, live }: {
  onLink(href: string): void; agents: Step[]; live: boolean; agentId?: string; onExpand?(open: boolean): void
}) {
  const launched = live ? t('已启动', 'Started') : t('已结束', 'Ended')
  const done = agents.filter(agent => agent.status === 'success').length
  const target = useRef<HTMLDetailsElement>(null)
  useEffect(() => { target.current?.scrollIntoView({ block: 'nearest' }) }, [agentId])
  useEffect(() => () => onExpand?.(false), [onExpand])
  return <details className="native-agents" open={!!agentId} onToggle={e => onExpand?.(e.currentTarget.open)}>
    <summary className="flex"><ChevronRight size={14}/><GitFork size={15}/>{t('原生代理', 'Native agents')}<Tag tone="count">{agents.length}</Tag>
      <Tag><LockKeyhole size={12}/>{t('仅可查看', 'View only')}</Tag><span className="stretch"/><small>{agents[0].launched ? launched : done + t(' 个已完成', ' completed')}</small>
    </summary>
    {agents.map((agent, i) => <details className="agent-thread" key={agent.id} ref={agentId === agent.id ? target : null}
      open={agentId ? agentId === agent.id : i === 0}>
      <summary className="flex">
        <ChevronRight size={14}/><StatusDot state={agent.status === 'success' ? 'completed' : !live && agent.status === 'running' ? 'stopped' : agent.status}/>
        <b className="clip" title={agent.title}>{agent.title}</b><LockKeyhole size={13}/><Duration step={agent} live={live}/>
        {agent.tokens != null && <small>·  {tokens(agent.tokens)}</small>}
        <span className="stretch"/>{agent.launched ? <small>{launched}</small> : agent.status === 'success' ? <small className="completed">{t('已完成', 'Done')}</small> :
          agent.status === 'failed' ? <small className="failed">{t('失败', 'Failed')}</small> :
          live ? <small className="running">{t('进行中', 'Running')}</small> : <small>{t('已停止', 'Stopped')}</small>}
      </summary>
      {agent.prompt && <RichText onLink={onLink} text={agent.prompt}/>}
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
  const status = !live && step?.status === 'running' ? 'stopped' : step?.status
  return <div className={'du-step ' + (status ?? '')}>
    <CommandCard title={step?.changes && !step.title.startsWith('write_file') ? t('修改文件', 'Edit files') : step?.title ?? t('终端输出', 'Terminal output')} open={open} onToggle={e => {
        set(e.currentTarget.open)
        if (e.currentTarget.open && load) {
          fail('')
          void load().catch(() => fail(t('无法读取输出，请重新展开重试。','Could not read output. Reopen to retry.')))
        }
      }}
      meta={step && status && <><Duration step={step} live={live}/>{status === 'success' ? <CircleCheck size={14} className="completed" aria-label={t('完成', 'Done')}/> :
        status === 'failed' ? <CircleX size={14} className="failed" aria-label={t('失败', 'Failed')}/> : <StatusDot state={status}/>}</>}>
      {open && step?.command && step.command !== step.title && <pre>{step.command}</pre>}
      {open && error && <span role="alert">{error}</span>}
      {open && (output ? visible && <Suspense><Terminal output={output} offset={output.offset}/></Suspense> : step?.output ?? step?.changes?.map(f => f.path).join('\n'))}
    </CommandCard>
    {step?.status === 'failed' && <div role="alert" className="du-step-error">
      {step.error ? <span title={step.error}>{cleanSummary(step.error)}</span> : (step.exitCode != null ? t('退出码 ', 'Exit code ') + step.exitCode : t('调用失败', 'Call failed'))}
    </div>}
  </div>
}

export function Stats({ files }: { files: TurnChanges['files'] }) {
  const [added, removed] = files.reduce(([a, r], f) => [a + (f.additions ?? 0), r + (f.deletions ?? 0)], [0, 0])
  return <span className="file-totals">{added > 0 && <span className="completed">+{added}</span>}
    {removed > 0 && <span className="failed">−{removed}</span>}</span>
}

export function TurnDiff({ onLink, turn, visible, files, workspace, root, expanded, undo, review }: {
  onLink(href: string): void; workspace: string; root?: string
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
  const mixed = files.some(f => f.possible)
  const shown = expanded || all || mixed ? files : files.slice(0, 3)
  const cards = shown.map((file, i) => {
    const title = file.from ? file.from + ' → ' + file.path : file.path
    const short = names.get(name(file.path))!.length > 1 ? file.path : name(file.path)
    const label = file.from ? (name(file.from) === short ? title : name(file.from) + ' → ' + short) : short
    const { absolute, relative, href } = turnFile(workspace, file.path, root)
    return <div key={file.path} title={absolute}><DiffCard onOpen={() => onLink(href)} title={expanded ? title : label}
      open={open.has(i)} patch={open.has(i) ? file.diff ?? patches?.[i] : undefined}
      onToggle={e => {
        const show = e.currentTarget.open
        set(old => {
          const next = new Set(old)
          if (show) next.add(i)
          else next.delete(i)
          return next
        })
      }} meta={<>
        {file.additions === null ? t('二进制', 'Binary') : expanded ? <Stats files={[file]}/> : undefined}
        <span className="file-actions" onClick={e => { e.preventDefault(); e.stopPropagation() }}>
          <button title={t('打开', 'Open')} aria-label={t('打开', 'Open')} onClick={() => onLink(href)}><ExternalLink size={14}/></button>
          {relative && <button title={t('在访达中显示', 'Show in Finder')} aria-label={t('在访达中显示', 'Show in Finder')}
            onClick={() => run(async () => { await perform({ kind: 'file.reveal', sessionId: turn.sessionId, turnId: turn.turnId, path: relative }) })}>
            <FolderOpen size={14}/></button>}
        </span>
      </>}/>
      {open.has(i) && (file.additions === null || file.from && !file.additions && !file.deletions) &&
        <small>{file.additions === null ? t('二进制文件，无文本差异', 'No text diff for binary file') : title}</small>}
    </div>
  })
  const groups = mixed ? <>
    {files.some(f => !f.possible) && <small>{t('确定属于本轮', 'From this turn')}</small>}
    {cards.filter((_, i) => !files[i].possible)}
    <small>{t('可能混入', 'Possibly unrelated')} · {t('同期有其他会话运行，默认不撤销', 'Concurrent sessions ran. Excluded from undo by default.')}</small>
    {cards.filter((_, i) => files[i].possible)}
  </> : cards
  return <>
    {expanded ? groups : <section className="turn-files">
      <header><span>{mixed ? t('本轮改动', 'Turn changes') : t('已修改 ' + files.length + ' 个文件', files.length + ' files changed')}</span>
        <Stats files={files}/>
        <button onClick={review ?? (() => {
          showAll(true)
          set(open.size ? new Set<number>() : new Set(files.map((_, i) => i)))
        })}>{!review && open.size ? t('收起更改','Hide changes') : t('查看更改','View changes')}</button>
        {undo && <button type="button" onClick={undo}>{t('撤销','Undo')}</button>}
      </header>
      {groups}
      {!mixed && files.length > 3 && <button className="show-files" aria-expanded={all} onClick={() => {
        if (all) set(current => new Set([...current].filter(index => index < 3)))
        showAll(!all)
      }}>{all ? t('收起','Show less') : t('再显示 ' + (files.length - 3) + ' 个', 'Show ' + (files.length - 3) + ' more')}</button>}
    </section>}
    {!!open.size && files.length > 0 && turn.checks === 'not-run' && <small>{checkLabel(turn.checks)}</small>}
    {message && <output>{message}</output>}
  </>
}

export function Handoff({ onLink, master, run, navigate, turn, row, detail, verification }: Required<Selection> & {
  verification?: TurnActivity['verification']; detail?: TaskInfo; onLink(href: string): void; turn: SessionTurn; row: SessionRow }) {
  const [open, setOpen] = useState(false)
  const go = () => navigate({ panel: 'master', masterSessionId: master.id, runId: run.run })
  const { status, reason } = turnStatus(row, detail, turn, verification?.reason)
  const checks = checkLabel(status, true)
  const explanation = checkReason(verification?.reason, t)
  const evidence = verification && (explanation || verification.evidence.length > 0)
  const merge = turn.merge === 'ready' ? <MergeTag/> : mergeLabel(turn.merge)
  return <Card className="cf-card handoff">
    <div className="flex handoff-row">
      <button className="flex handoff-link" onClick={go}>
        <CornerUpLeft size={14}/><b>{t('已回传主会话', 'Sent to master')}</b>·<span className="clip">{master.title}</span>
        <ChevronRight size={12}/>Run {run.number}
      </button>
      {(turn.result || evidence) && <button className="flex handoff-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? t('收起', 'Collapse') : t('回传内容', 'View handoff')}<ChevronRight size={12}/>
      </button>}
      <Time at={turn.providerEndedAt}/>
      <button className="flex" aria-label={t('打开主会话', 'Open master')} onClick={go}><ArrowUpRight size={14}/></button>
    </div>
    <div className="flex handoff-meta">
      {row.branch && <><GitBranch size={14}/><span className="clip">{row.branch}</span></>}
      {checks && <span className={status === 'completed' || status === 'failed' ? status : 'amber'}>{checks}</span>}
      {reason && <span className="clip" title={reason}>{reason}</span>}
      {merge}
    </div>
    {open && evidence && <div className="check-evidence">
      <b>{t('验证证据', 'Verification evidence')}</b>
      {explanation && <span>{explanation}</span>}
      {verification.evidence.map((item, i) => <div key={i}>
        <code>{item.command}</code>
        <span className={item.result === 'passed' ? 'completed' : item.result === 'failed' ? 'failed' : 'amber'}>{checkLabel(item.result)}</span>
        {item.durationMs != null && <time>{item.durationMs} ms</time>}
      </div>)}
    </div>}
    {open && turn.result && <RichText onLink={onLink} text={turn.result}/>}
  </Card>
}
