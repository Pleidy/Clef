import { checkFailure, checkReason } from '../ports'
import { RichText } from './prompt'
import { lazy, Suspense, useEffect, useState } from 'react'
import {
  ArrowUpRight, Card, ChevronRight, CornerUpLeft, DiffCard, ExternalLink, FolderOpen, GitBranch,
} from '@clef/desktop-ui'
import type { SessionTurn, TurnChanges } from '@clef/contracts'
import type { CommandOutput, SessionRow, TaskInfo, TurnActivity } from '../ports'
import { turnFile } from './turn-files'
import { perform, useTask } from './actions'
import { t } from './language'
import { checkLabel, mergeLabel, turnStatus } from './model'
import type { Selection } from './shell'
import { MergeTag } from './tree'

const Terminal = lazy(() => import('./terminal'))
const compactNumber = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })

export function tokens(count: number) {
  return compactNumber.format(count).toLowerCase() + ' tokens'
}

export function Time({ at }: { at?: number }) {
  return at != null && <time>{new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}</time>
}

export function Command({ output, visible, load }: {
  load?(): Promise<void>; output?: CommandOutput; visible: boolean
}) {
  const [error, fail] = useState(false)
  useEffect(() => {
    if (load) void load().catch(() => fail(true))
  }, [])
  return <div className="cf-command">
    {error && <span role="alert">{t('无法读取输出，请重新展开重试。','Could not read output. Reopen to retry.')}</span>}
    {output && visible && <Suspense><Terminal output={output} offset={output.offset}/></Suspense>}
  </div>
}

export function Stats({ files }: { files: TurnChanges['files'] }) {
  const [added, removed] = files.reduce(([a, r], f) => [a + (f.additions ?? 0), r + (f.deletions ?? 0)], [0, 0])
  return <span className="file-totals">{added > 0 && <span className="completed">+{added}</span>}
    {removed > 0 && <span className="failed">−{removed}</span>}</span>
}

export function TurnDiff({ onLink, turn, visible, files, workspace, root, expanded, undo, review, verification }: {
  onLink(href: string): void; workspace: string; root?: string
  undo?: () => void; review?: () => void; verification?: TurnActivity['verification']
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
  // Group for display, but keep patch and disclosure indices in the original diff order.
  const confirmed: number[] = [], possible: number[] = []
  files.forEach((file, i) => (file.possible ? possible : confirmed).push(i))
  const order = [...confirmed, ...possible]
  const preview = order.slice(0, 3)
  const shown = expanded || all ? order : preview
  const cards = shown.map(i => {
    const file = files[i]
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
  const groups = possible.length ? <>
    {confirmed.length > 0 && <small>{t('确定属于本轮', 'From this turn')}</small>}
    {cards.slice(0, confirmed.length)}
    <small>{t('可能混入 ' + possible.length + ' 个文件', possible.length + ' possibly unrelated')} · {t('同期有其他会话运行，默认不撤销', 'Concurrent sessions ran. Excluded from undo by default.')}</small>
    {cards.slice(confirmed.length)}
  </> : cards
  return <>
    {expanded ? groups : <section className="turn-files">
      <header><span>{possible.length ? t('本轮涉及 ' + files.length + ' 个文件', files.length + ' files in this turn') : t('已修改 ' + files.length + ' 个文件', files.length + ' files changed')}</span>
        <Stats files={files}/>
        <button onClick={review ?? (() => {
          showAll(true)
          set(open.size ? new Set<number>() : new Set(order))
        })}>{!review && open.size ? t('收起更改','Hide changes') : t('查看更改','View changes')}</button>
        {undo && <button type="button" onClick={undo}>{t('撤销','Undo')}</button>}
      </header>
      {groups}
      {files.length > preview.length && <button className="show-files" aria-expanded={all} onClick={() => {
        if (all) set(current => new Set(preview.filter(index => current.has(index))))
        showAll(!all)
      }}>{all ? t('收起','Show less') : t('再显示 ' + (files.length - preview.length) + ' 个', 'Show ' + (files.length - preview.length) + ' more')}</button>}
    </section>}
    {!!open.size && files.length > 0 && turn.checks === 'failed' && <small>
      {t('检查记录', 'Check history')} · {checkFailure(verification, t)}
    </small>}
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
  const explanation = verification?.checks === 'failed' ? checkFailure(verification, t) : checkReason(verification?.reason, t)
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
      {open && checks && <span className={status === 'completed' || status === 'failed' ? status : 'amber'}>{checks}</span>}
      {open && reason && <span className="clip" title={reason}>{reason}</span>}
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
