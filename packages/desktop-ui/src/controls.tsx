import { useMemo, type ComponentProps, type ReactNode } from 'react'
import { Lines } from './lines.tsx'
import { patchRows } from './patch.ts'
import { ChevronDown, ChevronRight, FileCode, LockKeyhole, ShieldQuestion, Terminal } from 'lucide-react'
import './controls.css'

export type DotState = 'running' | 'waiting' | 'completed' | 'failed' | 'stopped' | 'queued'

export function StatusDot({ state, label }: { state: DotState; label?: string }) {
  return <i className="cf-dot" data-state={state} aria-label={label} title={label}/>
}

export function Button({ tone = 'default', ...props }: ComponentProps<'button'> & { tone?: 'default' | 'primary' | 'danger' | 'plain' }) {
  return <button type="button" className="cf-button" data-tone={tone} {...props}/>
}

export function Tag({ tone, children }: { tone?: 'accent' | 'amber' | 'count' | 'unread'; children: ReactNode }) {
  return <span className="cf-tag" data-tone={tone}>{children}</span>
}

export function Input({ leading, trailing, ...props }: ComponentProps<'input'> & { leading?: ReactNode; trailing?: ReactNode }) {
  return <label className="cf-input">{leading}<input {...props}/>{trailing}</label>
}

export function Tabs<T extends string>({ items, value, onChange }: {
  items: { id: T; label: string; count?: number }[]; value: T; onChange(id: T): void
}) {
  return <nav className="cf-tabs">{items.map(({ id, label, count }) =>
    <button key={id} aria-pressed={value === id} onClick={() => onChange(id)}>
      {label}{count !== undefined && <Tag tone="count">{count}</Tag>}
    </button>)}</nav>
}

export function TreeNode({ level, title, state, label, selected, expanded, toggle, children, ...props }: {
  level: 'master' | 'run' | 'child' | 'agent' | 'standalone'
  title: string; state?: DotState; label?: string; selected?: boolean; expanded?: boolean; toggle?(): void
} & ComponentProps<'button'>) {
  return <div className="cf-node" data-level={level} data-selected={selected}>
    {toggle && <button className="cf-toggle" aria-label={title} aria-expanded={expanded} onClick={toggle}>
      {expanded ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}
    </button>}
    <button {...props} title={title} aria-current={selected}>
      {state && <StatusDot state={state} label={label}/>}
      <span className="cf-name">{title}</span>{children}
      {level === 'agent' && <LockKeyhole size={12}/>}
    </button>
  </div>
}

export function Table(props: ComponentProps<'table'>) {
  return <table className="cf-table" {...props}/>
}

export function Card(props: ComponentProps<'section'>) {
  return <section className="cf-card" {...props}/>
}

type ReviewProps = { title: string; onOpen?(): void; meta?: ReactNode; children: ReactNode; open?: boolean; onToggle?: ComponentProps<'details'>['onToggle'] }
function Review({ title, onOpen, meta, children, open, onToggle, diff }: ReviewProps & { diff?: boolean }) {
  return <details className="cf-card cf-review" open={open} onToggle={onToggle}>
    <summary>{diff ? <FileCode size={16}/> : <Terminal size={16}/>}
      {onOpen ? <button className="cf-name" onClick={onOpen}>{title}</button> :
        <span className={diff ? 'cf-name' : 'cf-name cf-mono'}>{title}</span>}{meta}<ChevronRight size={13}/>
    </summary>
    <div className={diff ? 'cf-diff' : 'cf-command'}>{children}</div>
  </details>
}

export function CommandCard(props: ReviewProps) { return <Review {...props}/> }
export function DiffCard({ patch, ...props }: Omit<ReviewProps, 'children'> & { patch?: string }) {
  const edits = useMemo(() => patchRows(patch ?? '', false).rows.flatMap(row =>
    'note' in row ? [] : [row.left ?? row.right!]), [patch])
  return <Review {...props} diff>
    <Lines count={edits.length} label={props.title} render={i => {
      const edit = edits[i]
      return <div data-edit={edit.type}><span>{edit.after ?? edit.before}</span>
        <span className="cf-sign">{edit.type === 'add' ? '+' : edit.type === 'remove' ? '−' : ' '}</span>  {edit.text}</div>
    }}/>
  </Review>
}

export function ApprovalCard({ title, source, meta, children, actions, icon }: {
  title: string; source: ReactNode; meta?: ReactNode; children: ReactNode; actions: ReactNode; icon?: ReactNode
}) {
  return <Card><div className="cf-approval">
    <header>{icon ?? <ShieldQuestion size={16}/>}<strong>{title}</strong>{meta}</header>
    <div>{source}</div>{children}<footer>{actions}</footer>
  </div></Card>
}
