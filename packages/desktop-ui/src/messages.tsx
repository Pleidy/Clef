import { Gallery } from './gallery.tsx'
export { Gallery, copyImage } from './gallery.tsx'
import { lazy, Suspense, useMemo, useRef, useState, type ReactNode } from 'react'
import { useVisibleClock } from './clock.ts'
import { Brain, ChevronRight, CircleAlert, CircleCheck, Clock3, ListChecks, MessageCircleQuestion, Terminal } from 'lucide-react'
import type { Artifact, Decision, MessageBlock } from '@clef/contracts'
import { blockKey, sections } from './blocks.ts'
import { Lines } from './lines.tsx'
import { duration, labels, Surface, type Appearance } from './ui.tsx'
import './messages.css'

const Markdown = lazy(() => import('./markdown.tsx'))
export interface ToolDetail {
  card?: ReactNode
  status: 'running' | 'stopped' | 'success' | 'failed' | 'waiting'
  output?: string
  error?: string
  startedAt?: number
  endedAt?: number
}
export interface TurnImage extends Pick<Artifact, 'artifactId' | 'ref' | 'summary'> {
  thumbnail?(): Promise<string>
  original?(): Promise<string>
  src: string
  localPath?: string
}
export interface MessageProps extends Appearance {
  afterText?: (block: MessageBlock) => ReactNode
  blocks: readonly MessageBlock[]
  tools?: ReadonlyMap<string, ToolDetail>
  decisions?: readonly Decision[]
  onDecision?: (decision: Decision) => void
  images?: readonly TurnImage[]
  onOpenFile?(path: string): void
  onRevealFile?(path: string): void
  renderImage?: (src: string, alt: string) => ReactNode
  resolveFile?: (token: string, explicit?: boolean) => string | undefined
  onLink?: (href: string) => void
}

function Elapsed({ start, end }: { start: number; end?: number }) {
  const ref = useRef<HTMLSpanElement>(null)
  const now = useVisibleClock(ref, end == null)
  return <span ref={ref} className="du-muted">{duration((end ?? now) - start)}</span>
}

function firstPoint(text: string) {
  for (const line of text.split('\n')) {
    const point = line.replaceAll('**', '').trim().replace(/^(?:#+\s*|(?:[-+*]|\d+[.)])(?:\s+|$))+/, '').trim()
    if (point) return point.length > 60 ? point.slice(0, 60) + '…' : point
  }
}

function Step({ block, tool, locale, onLink, resolveFile }: Pick<MessageProps, 'locale' | 'onLink' | 'resolveFile'> & { block: MessageBlock; tool?: ToolDetail }) {
  const t = labels(locale)
  const [open, setOpen] = useState(block.kind === 'plan')
  const plan = block.kind === 'plan'
  const thinking = block.kind === 'reasoningSummary'
  const status = tool?.status
  const Icon = plan ? ListChecks : thinking ? Brain : status === 'failed' ? CircleAlert :
    status === 'success' ? CircleCheck : status === 'running' ? Clock3 : status === 'waiting' ? MessageCircleQuestion : Terminal
  const boundary = block.text.indexOf('\n')
  const point = thinking && firstPoint(block.text)
  const title = plan ? t('计划', 'Plan') : thinking ? t('思考摘要', 'Reasoning') + (point ? ' · ' + point : '') :
    boundary < 0 ? block.text : block.text.slice(0, boundary)
  const output = tool?.output ?? (boundary < 0 ? '' : block.text.slice(boundary + 1))
  const lines = useMemo(() => open && output ? output.split('\n') : [], [output, open])
  const expandable = block.kind !== 'tool' || !!output
  return <div className={thinking ? 'du-step du-thinking' : 'du-step ' + (status ?? '')}>
    <button className="du-row du-step-title" disabled={!expandable} aria-expanded={expandable ? open : undefined} onClick={() => setOpen(!open)}>
      <Icon /><span className="du-fill">{title}</span>
      {status && <span className="du-status">{{
        running: t('执行中', 'Running'), stopped: t('已停止', 'Stopped'), success: t('完成', 'Done'), failed: t('失败', 'Failed'), waiting: t('待处理', 'Pending'),
      }[status]}</span>}
      {tool?.startedAt != null && (tool.endedAt != null || status === 'running') && <Elapsed start={tool.startedAt} end={tool.endedAt} />}
      {expandable && <ChevronRight />}
    </button>
    {tool?.error && <div role="alert" className="du-step-error">{tool.error}</div>}
    {open && <div className="du-step-body">{block.kind === 'tool' ?
      <Lines label={title} count={lines.length} render={i => lines[i]} />
      : <Suspense fallback={block.text}><Markdown text={block.text} locale={locale} onLink={onLink} resolveFile={resolveFile} /></Suspense>}</div>}
  </div>
}

export default function MessageBlocks({ afterText, blocks, tools, images, decisions, onDecision, onLink, resolveFile, renderImage, onOpenFile, onRevealFile, ...appearance }: MessageProps) {
  const { locale } = appearance
  const t = labels(locale)
  const [mode, setMode] = useState('all')
  const items = useMemo(() => sections(blocks), [blocks])
  const shown = items.filter(item => {
    if (item.kind !== 'tool') return true
    const detail = tools?.get(blockKey(item))
    return mode === 'all' || (mode === 'success' && detail?.status !== 'success') ||
      detail?.error || detail?.status === 'failed' || detail?.status === 'waiting'
  })
  const key = (i: number) => blockKey(shown[i])
  function render(i: number) {
    const item = shown[i]
    return <div key={key(i)} className="du-block" data-block-id={item.blockId}>
      {item.kind === 'text' ?
        <Suspense fallback={<div className="du-raw">{item.text}</div>}>
          <Markdown text={item.text} locale={locale} onLink={onLink} resolveFile={resolveFile} renderImage={renderImage} />
        </Suspense> :
        tools?.get(key(i))?.card ?? <Step block={item} tool={tools?.get(key(i))} locale={locale} onLink={onLink} resolveFile={resolveFile} />}
      {item.kind === 'text' && afterText?.(item)}
    </div>
  }
  return <Surface {...appearance} className="du-messages">
    {items.some(x => x.kind !== 'text') && <header className="du-row">
      <span className="du-muted du-fill">{t('执行过程', 'Activity')}</span>
      <select aria-label={t('显示模式', 'Display mode')} value={mode} onChange={e => setMode(e.target.value)}>
        <option value="all">{t('全部', 'All steps')}</option>
        <option value="success">{t('隐藏成功工具', 'Hide successful tools')}</option>
        <option value="hidden">{t('隐藏工具', 'Hide tools')}</option>
      </select>
    </header>}
    {shown.map((_, i) => render(i))}
    {images?.length ? <Gallery onOpenFile={onOpenFile} onRevealFile={onRevealFile} images={images} locale={locale} /> : null}
    {decisions?.filter(d => d.state.status === 'pending').map(d =>
      <div key={d.requestId} className="du-row du-decision"><MessageCircleQuestion />
        <b>{t('待办', 'Pending')}</b><span className="du-fill">{d.prompt.text}</span>
        {onDecision && <button onClick={() => onDecision(d)}>{t('查看', 'Review')}<ChevronRight /></button>}
      </div>)}
  </Surface>
}
