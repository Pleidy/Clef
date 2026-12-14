import { lazy, Suspense, useMemo, useRef, useState, type ReactNode } from 'react'
import { useVisibleClock } from './clock.ts'
import { Copy, Download, Maximize2, Brain, ChevronRight, CircleAlert, CircleCheck, Clock3, ListChecks, MessageCircleQuestion, Terminal, X } from 'lucide-react'
import type { Artifact, Decision, MessageBlock } from '@clef/contracts'
import { blockKey, sections } from './blocks.ts'
import { Lines } from './lines.tsx'
import { duration, labels, Surface, type Appearance } from './ui.tsx'
import { VirtualList } from './virtual.tsx'
import './messages.css'

const Markdown = lazy(() => import('./markdown.tsx'))
export interface ToolDetail {
  card?: ReactNode
  status: 'running' | 'success' | 'failed' | 'waiting'
  output?: string
  error?: string
  startedAt?: number
  endedAt?: number
}
export interface TurnImage extends Pick<Artifact, 'artifactId' | 'ref' | 'summary'> {
  src: string
}
export interface MessageProps extends Appearance {
  afterText?: (block: MessageBlock) => ReactNode
  blocks: readonly MessageBlock[]
  tools?: ReadonlyMap<string, ToolDetail>
  decisions?: readonly Decision[]
  onDecision?: (decision: Decision) => void
  images?: readonly TurnImage[]
  onLink?: (href: string) => void
}

function Elapsed({ start, end }: { start: number; end?: number }) {
  const ref = useRef<HTMLSpanElement>(null)
  const now = useVisibleClock(ref, end == null)
  return <span ref={ref} className="du-muted">{duration((end ?? now) - start)}</span>
}

function Step({ block, tool, locale, onLink }: Pick<MessageProps, 'locale' | 'onLink'> & { block: MessageBlock; tool?: ToolDetail }) {
  const t = labels(locale)
  const [open, setOpen] = useState(block.kind === 'plan')
  const plan = block.kind === 'plan'
  const thinking = block.kind === 'reasoningSummary'
  const status = tool?.status
  const Icon = plan ? ListChecks : thinking ? Brain : status === 'failed' ? CircleAlert :
    status === 'success' ? CircleCheck : status === 'running' ? Clock3 : status === 'waiting' ? MessageCircleQuestion : Terminal
  const boundary = block.text.indexOf('\n')
  const title = plan ? t('计划', 'Plan') : thinking ? t('思考摘要', 'Reasoning summary') :
    boundary < 0 ? block.text : block.text.slice(0, boundary)
  const output = tool?.output ?? (boundary < 0 ? '' : block.text.slice(boundary + 1))
  const lines = useMemo(() => open && output ? output.split('\n') : [], [output, open])
  const expandable = block.kind !== 'tool' || !!output
  return <div className={'du-step ' + (status ?? '')}>
    <button className="du-row du-step-title" disabled={!expandable} aria-expanded={expandable ? open : undefined} onClick={() => setOpen(!open)}>
      <Icon /><span className="du-fill">{title}</span>
      {status && <span className="du-status">{{
        running: t('执行中', 'Running'), success: t('完成', 'Done'), failed: t('失败', 'Failed'), waiting: t('待处理', 'Pending'),
      }[status]}</span>}
      {tool?.startedAt != null && (tool.endedAt != null || status === 'running') && <Elapsed start={tool.startedAt} end={tool.endedAt} />}
      {expandable && <ChevronRight />}
    </button>
    {tool?.error && <div role="alert" className="du-step-error">{tool.error}</div>}
    {open && <div className="du-step-body">{block.kind === 'tool' ?
      <Lines label={title} count={lines.length} render={i => lines[i]} />
      : <Suspense fallback={block.text}><Markdown text={block.text} locale={locale} onLink={onLink} /></Suspense>}</div>}
  </div>
}

function Thumbnail({ image, locale, open }: { image: TurnImage; locale: Appearance['locale']; open: () => void }) {
  const t = labels(locale)
  const ref = useRef<HTMLImageElement>(null)
  const [notice, notify] = useState('')
  const view = t('查看原图','View original')
  async function copy() {
    const img = ref.current!
    try {
      await img.decode()
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      canvas.getContext('2d')!.drawImage(img,0,0)
      const blob = await new Promise<Blob>((resolve,reject) => canvas.toBlob(v => v ? resolve(v) : reject(), 'image/png'))
      await navigator.clipboard.write([new ClipboardItem({ 'image/png':blob })])
      notify(t('已复制','Copied'))
    } catch { notify(t('复制失败','Copy failed')) }
  }
  return <div className="du-thumb" onMouseLeave={()=>notify('')}>
    <button type="button" onClick={open} aria-label={view}>
      <img ref={ref} loading="lazy" src={image.src} alt={image.summary ?? image.ref} />
    </button>
    <div className="du-image-tools">
      <button type="button" onClick={open} title={view} aria-label={view}><Maximize2 size={14}/></button>
      <button type="button" onClick={copy} title={t('复制图片','Copy image')} aria-label={t('复制图片','Copy image')}><Copy size={14}/></button>
      <a download={image.ref.split('/').pop()||'image'} href={image.src} title={t('下载图片','Download')} aria-label={t('下载图片','Download')}><Download size={14}/></a>
      <small role="status">{notice}</small>
    </div>
  </div>
}

function Gallery({ images, locale }: { images: readonly TurnImage[]; locale: Appearance['locale'] }) {
  const t = labels(locale)
  const dialog = useRef<HTMLDialogElement>(null)
  const [selected, select] = useState<TurnImage>()
  return <div className="du-gallery" data-multiple={images.length>1}>
    {images.map(image => <Thumbnail key={image.artifactId} image={image} locale={locale}
      open={() => { select(image); dialog.current!.showModal() }} />)}
    <dialog ref={dialog} aria-label={t('图片预览', 'Image preview')} onClose={() => select(undefined)}>
      {selected && <><header className="du-row">
        <span className="du-fill">{selected.summary ?? selected.ref}</span>
        <button aria-label={t('关闭', 'Close')} onClick={() => dialog.current!.close()}><X /></button>
      </header><img src={selected.src} alt={selected.summary ?? selected.ref} /></>}
    </dialog>
  </div>
}

export default function MessageBlocks({ afterText, blocks, tools, images, decisions, onDecision, onLink, ...appearance }: MessageProps) {
  const { locale } = appearance
  const t = labels(locale)
  const [mode, setMode] = useState('all')
  const items = useMemo(() => sections(blocks), [blocks])
  const shown = items.filter(item => {
    if (item.kind !== 'tool') return mode !== 'final' || (item.kind === 'text' && item.mode === 'final')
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
          <Markdown text={item.text} locale={locale} onLink={onLink} />
        </Suspense> :
        tools?.get(key(i))?.card ?? <Step block={item} tool={tools?.get(key(i))} locale={locale} onLink={onLink} />}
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
        <option value="final">{t('只看最终回复', 'Final answer only')}</option>
      </select>
    </header>}
    {shown.length > 80 ? <VirtualList count={shown.length} render={render} itemKey={key} /> : shown.map((_, i) => render(i))}
    {images?.length ? <Gallery images={images} locale={locale} /> : null}
    {decisions?.filter(d => d.state.status === 'pending').map(d =>
      <div key={d.requestId} className="du-row du-decision"><MessageCircleQuestion />
        <b>{t('待办', 'Pending')}</b><span className="du-fill">{d.prompt.text}</span>
        {onDecision && <button onClick={() => onDecision(d)}>{t('查看', 'Review')}<ChevronRight /></button>}
      </div>)}
  </Surface>
}
