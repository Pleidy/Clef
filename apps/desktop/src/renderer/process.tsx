import type { Decision } from '@clef/contracts'
import { approvalLabel, Result } from './decision'
import { OpenBeside } from './alongside'
import { FindText, FinalOnly, Reveal } from './reading'
import { useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronRight, CircleAlert, CircleCheck, FileText, GitBranch, Pencil, Search, Sparkles, SquareTerminal, X, ArrowUpRight, displayModel, useVisibleClock } from '@clef/desktop-ui'
import { requestText, groups, describeProcess, type ProcessAction, type Route, type SessionRow } from '../ports'
import { compactTokens, childState } from './child-model'
import { sessionRoute } from './tree'
import { t, summary, explanation } from './language'
import './process.css'

export { actionKind, category, groups } from '../ports'
export type Action = ProcessAction & { card?: (single: boolean) => ReactNode; title?: string; description?: string; approvals?: Decision[]
  error?: string; exitCode?: number }
export const describe = (items: Action[]) => describeProcess(items, t)

export function operationLabel(action: Action) {
  const { label, examples } = describe([action])
  return [label, examples].filter(Boolean).join(' ')
}

export function elapsed(ms: number) {
  const s = Math.floor(ms / 1000)
  return (s >= 60 ? Math.floor(s / 60) + t(' 分 ', 'm ') : '') + s % 60 + t(' 秒', 's')
}

export function Operations({ items }: { items: Action[] }) {
  return groups(items).map((list, i) => <Operation key={i} items={list}/>)
}
function CommandFailure({ action }: { action: Action }) {
  const { error, exitCode } = action
  return <span className="command-failure" role="alert"><CircleAlert size={14}/>
    <span title={error}>{exitCode != null ? t('命令失败，退出码 ', 'Command failed, exit code ') + exitCode :
      error ? summary(error) : t('调用失败', 'Call failed')}</span>
  </span>
}

function Operation({ items }: { items: Action[] }) {
  const [open, set] = useState(false)
  const query = useContext(FindText).toLowerCase()
  const reveal = !!query && items.some(item => [item.title, item.value, item.command, item.output].some(text => text?.toLowerCase().includes(query)))
  const group = useRef<HTMLDetailsElement>(null)
  const [jump, request] = useState(0)
  const { kind, label, examples, repeat } = describe(items)
  const approvals = items.flatMap(a => a.approvals ?? [])
  const single = items.length === 1 && items[0].command ? items[0] : undefined
  const common = items[0].description && items.every(a => a.description === items[0].description) ? items[0].description : undefined
  const total = items.length > 1 && !repeat && (items.some(a => a.status === 'running') ||
    (kind === 'read' || kind === 'edit') && new Set(items.map(a => a.command || a.value)).size !== items.length)
  const failed = items.filter(a => a.status === 'failed').length
  const stopped = items.filter(a => a.status === 'stopped').length
  const noResult = t('没有返回结果', 'No result returned')
  const running = items.some(a => a.status === 'running')
  const ms = items.reduce((n, a) => n + (a.ms ?? 0), 0)
  const Icon = kind === 'read' ? FileText : kind === 'edit' ? Pencil : kind === 'search' ? Search : kind === 'separate' ? GitBranch : SquareTerminal
  useLayoutEffect(() => {
    if (!jump) return
    const target = group.current?.querySelectorAll<HTMLElement>('[data-failed=true]').item(failed - 1)
    const detail = target?.querySelector('details')
    if (detail) detail.open = true
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'nearest' })
  }, [jump])
  return <details open={reveal || open} ref={group} className="chat-actions" data-error={!!failed} data-stopped={!!stopped} onToggle={e => set(e.currentTarget.open)}>
    <summary title={stopped ? noResult : undefined}><Icon size={15}/><span className="clip">
        {single ? single.description ?? (single.status === 'running' ? t('正在运行 ', 'Running ') : t('运行了 ', 'Ran ')) + single.command!.split('\n')[0] :
          <>{label} <span>{common ?? examples}</span></>}</span>
      <span className="op-status">{!!approvals.length && <b className="completed"><CircleCheck size={13}/>{approvalLabel(approvals.length)}</b>}{!!stopped && <span className="stopped">{items.length > 1 && stopped + ' '}{t('已中断','Interrupted')}</span>}
      {failed > 0 && items.length > 1 && <button onClick={e => { e.preventDefault(); group.current!.open = true; set(true); request(n => n + 1) }}>
        {failed}{t(' 项失败', ' failed')}</button>}</span>
      <small>{repeat ? '×' + repeat : total ? t(items.length + ' 项操作', items.length + ' actions') : ''}</small><time>{ms >= 1000 && elapsed(ms)}</time>
      {failed ? <X aria-label={t('失败','Failed')} size={14}/> : running ? <i className="rail-spinner"/> : stopped ? <X className="stopped" size={14}/> : <Check className="completed" size={14}/>}
      <ChevronRight size={14} className="op-chevron"/>
      {items.length === 1 && !!failed && !reveal && !open && <CommandFailure action={items[0]}/>}
    </summary>
    {(reveal || open) && items.map((a, i) => <div className="op-detail" data-single={!!single} key={i} tabIndex={-1} data-failed={a.status === 'failed'}>
      {a.approvals?.map(d => d.state.status === 'delivered' && <div className="decision-history" key={d.requestId}>
        <code>{requestText(d)}</code><Result result={d.state.result}/>
      </div>)}
      {a.status === 'stopped' && <small>{noResult}</small>}
      {a.card?.(!!single) ?? <><pre>{a.command || a.value}</pre>{a.output && <pre title={a.output}>{explanation(a.output)}</pre>}</>}
      {a.status === 'failed' && <CommandFailure action={a}/>}
    </div>)}
  </details>
}
export function Thinking({ text }: { text: string }) {
  return <details className="thought"><summary><Sparkles size={15}/>{t('思考过程','Thinking')}</summary><pre>{text}</pre></details>
}

export function folded(count: number, live: boolean, reveal: boolean, expanded: boolean) {
  return count > 0 && !live && !reveal && !expanded
}

export function Process({ count, live, ms, reveal = false, children }: {
  count: number; live: boolean; ms?: number | null; reveal?: boolean; children(show: boolean, final: boolean): ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const final = useContext(FinalOnly)
  const jumping = useContext(Reveal)
  const [expanded, set] = useState(false)
  const [manual, toggle] = useState<boolean>()
  useLayoutEffect(() => { toggle(undefined) }, [final])
  useLayoutEffect(() => { if (reveal) toggle(true) }, [reveal])
  useLayoutEffect(() => { if (jumping) toggle(undefined) }, [jumping])
  const show = manual ?? (jumping || reveal || !final && !folded(count, live, reveal, expanded))
  useLayoutEffect(() => {
    if (!live) return
    const el = ref.current!
    const changed = () => set(!!el.querySelector('details[open]'))
    el.addEventListener('toggle', changed, true)
    return () => el.removeEventListener('toggle', changed, true)
  }, [live])
  return <div className="turn-process" ref={ref}>
    {!live && count > 0 && <button className="round-summary" aria-expanded={show} onClick={() => toggle(!show)}>
      {ms != null && t('用时 ', 'Took ') + elapsed(ms) + ' · '}{count}{t(' 项操作', ' actions')}<ChevronRight size={14}/>
    </button>}
    {children(show, final && !show)}
  </div>
}

export function Dispatch({ rows, navigate }: { rows: SessionRow[], navigate(route: Route): void }) {
  const labels = {running:t('进行中','Running'),completed:t('已完成','Completed'),waiting:t('待处理','Needs attention'),
    stopped:t('已中断','Interrupted'),failed:t('失败','Failed')}
  return <section className="dispatch-list"><b><ArrowUpRight size={16}/>{t('派出了 ' + rows.length + ' 个任务', 'Dispatched ' + rows.length + ' tasks')}</b>
    {rows.map(r => <div className="flex" key={r.session}><button onClick={() => navigate(sessionRoute(r))}>
      <i data-state={childState(r)}/><strong className="clip">{summary(r.title)}</strong>
      <span className="stretch clip">{[r.provider, r.model && displayModel(r.model), r.effort].filter(Boolean).join(' · ')}</span>
      {labels[childState(r)]} <ChevronRight size={14}/>
    </button><OpenBeside row={r}/></div>)}</section>
}
export function Running({ active, start, label, operation, waiting, tokens }: {
  active?: boolean; start?: number; label?: string; operation?: string; waiting: number; tokens?: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  const now = useVisibleClock(ref, !!active || waiting > 0)
  return <div ref={ref} className="running-line" role="status">{(active || waiting > 0) && <>
    <i/><span className="clip">{operation || (waiting ? t('等待 ' + waiting + ' 个子会话','Waiting for ' + waiting + ' children') : label || t('思考中', 'Thinking'))}</span>
    {active && start != null && ' · ' + t('本轮 ', 'This turn ') + elapsed(Math.max(0, now - start))}
    {active && tokens != null && ' · ' + compactTokens(tokens) + ' tokens'}
  </>}</div>
}

export function dispatched(action: Action, rows: SessionRow[]) {
  if (!action.output || action.status === 'failed' || !(/(?:^|__)agent_(?:start|review|run|batch)$/.test(action.name) ||
    /\bclef\s+(?:agent[_ -])?(?:start|run|review|batch)\b/.test(action.command ?? ''))) return []
  const ids = new Set(Array.from(action.output.matchAll(/\bsession(?:_id|Id)?["']?\s*[:=]\s*["']?([\w.-]+)/g), m => m[1]))
  return rows.filter(row => ids.has(row.session))
}
