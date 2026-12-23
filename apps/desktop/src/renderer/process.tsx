import { OpenBeside } from './alongside'
import { FindText, FinalOnly, Reveal } from './reading'
import { useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Check, FileText, GitBranch, Pencil, Search, Sparkles, SquareTerminal, X, ArrowUpRight, displayModel, useVisibleClock } from '@clef/desktop-ui'
import { shellBody, type Route, type SessionRow } from '../ports'
import { compactTokens, childState } from './child-model'
import { sessionRoute } from './tree'
import { t, summary, explanation } from './language'
import './process.css'

export function actionKind(title: string, command?: string) {
  const body = shellBody(command ?? title).replace(/[ \t]+/g, ' ')
  const parts = body.split(/&&|\|\||[;\n|]/).map(s => s.trim().replace(/^(?:\w+=\S+\s+)*(?:\S*\/)?/, ''))
  if (parts.some(s => /^(?:sudo|rm|(?:npm|pnpm|yarn|bun|cargo|dotnet|deno|uv) publish|gh (?:\S+ )?(?:create|merge|close))\b/.test(s) ||
    /^git\s+(?:(?:-C\s+\S+|--\S+)\s+)*(?:commit\b|push\b|clean\b|rebase\b|reset\b.*--hard\b|branch\b.*\s(?:-[dD]|--delete)\b)/.test(s))) return 'separate'
  if (parts.every(s => /^(?:read_file|read|glob|grep|search_web|websearch|webfetch|rg|ls|cat|head|tail|find|pwd|wc|sed -n|git (?:status|diff|log|show))\b/i.test(s))) return 'read'
  return command ? 'command' : 'other'
}

export type Action = { name: string, value: string, status: string, command?: string, ms?: number, card?: ReactNode, output?: string }
export function category(a: Action) {
  if (actionKind(a.name, a.command) === 'separate' || /^(delete_file|publish|commit|push)$/i.test(a.name)) return 'separate'
  const name = a.command ? shellBody(a.command) : a.name
  if (/^(rg|grep|glob|find|search_web|websearch|webfetch|search|grep_search|file_search)\b/i.test(name)) return 'search'
  if (/^(edit|multiedit|write|apply_patch|write_file|edit_file|replace_file_content|修改文件)($|\s)/i.test(name)) return 'edit'
  if (actionKind(a.name, a.command) === 'read') return 'read'
  return a.command ? 'command' : 'tool/' + a.name
}
export function groups(items: Action[]) {
  const rows: Action[][] = []
  let prev = ''
  for (const item of items) {
    const key = category(item)
    if (key !== prev || key === 'separate') rows.push([])
    rows.at(-1)!.push(item)
    prev = key
  }
  return rows
}
export function describe(items: Action[]) {
  const current = items.findLast(a => a.status === 'running')
  const first = current ?? items[0], kind = category(first)
  const values = [...new Set((current ? [current] : items).map(a => (a.command || a.value).split('\n')[0]))]
  const n = values.length, count = items.length
  const files = kind === 'read' || kind === 'edit'
  const examples = values.slice(0, 4).map(v => files ? v.split('/').at(-1) : v).join(t('、', ', ')) + (n > 4 ? '…' : '')
  const name = first.name.replace(/^mcp__([^_].*?)__/, '$1 · ')
  const label = current ? (
    kind === 'read' ? t('正在查看', 'Reading') :
    kind === 'edit' ? t('正在修改', 'Editing') :
    kind === 'search' ? t('正在搜索', 'Searching') :
    first.command ? t('正在运行', 'Running') : t('正在使用 ', 'Using ') + name
  ) : kind === 'read' ? t('查看了 ' + n + ' 个文件', 'Read ' + n + (n === 1 ? ' file' : ' files')) :
    kind === 'edit' ? t('修改了 ' + n + ' 个文件', 'Edited ' + n + (n === 1 ? ' file' : ' files')) :
    kind === 'search' ? t('搜索了 ' + count + ' 次', 'Searched ' + count + (count === 1 ? ' time' : ' times')) :
    first.command ? n === 1 ? t('运行了', 'Ran') : t('运行了 ' + count + ' 条命令', 'Ran ' + count + ' commands') :
    first.name.startsWith('mcp__') ? t('使用了 ', 'Used ') + name : name
  return { kind, label, examples: examples === first.name && !first.command ? '' : examples,
    repeat: count > 1 && (n === 1 || kind.startsWith('tool/')) ? count : 0 }
}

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
function Operation({ items }: { items: Action[] }) {
  const [open, set] = useState(false)
  const query = useContext(FindText).toLowerCase()
  const reveal = !!query && items.some(item => [item.value, item.command, item.output].some(text => text?.toLowerCase().includes(query)))
  const group = useRef<HTMLDetailsElement>(null)
  const [jump, request] = useState(0)
  const { kind, label, examples, repeat } = describe(items)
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
    <summary title={stopped ? noResult : undefined}><Icon size={15}/><span className="clip">{label} <span>{examples}</span></span>
      <span className="op-status">{!!stopped && <span className="stopped">{items.length > 1 && stopped + ' '}{t('已中断','Interrupted')}</span>}
      {failed > 0 && items.length > 1 && <button onClick={e => { e.preventDefault(); group.current!.open = true; set(true); request(n => n + 1) }}>
        {failed}{t(' 项失败', ' failed')}</button>}</span>
      <small>{repeat ? '×' + repeat : ''}</small><time>{ms >= 1000 && elapsed(ms)}</time>
      {failed ? <X size={14}/> : running ? <i className="rail-spinner"/> : stopped ? <X size={14}/> : <Check size={14}/>}
    </summary>
    {(reveal || open) && items.map((a, i) => <div className="op-detail" key={i} tabIndex={-1} data-failed={a.status === 'failed'}>
      {a.status === 'stopped' && <small>{noResult}</small>}
      {a.card ?? <><pre>{a.command || a.value}</pre>{a.output && <pre title={a.output}>{explanation(a.output)}</pre>}</>}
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
      {ms != null && t('用时 ', 'Took ') + elapsed(ms) + ' · '}{count}{t(' 项操作', ' actions')}<span>›</span>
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
      {labels[childState(r)]} ›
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
