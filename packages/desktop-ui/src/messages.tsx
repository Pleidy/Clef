import { lazy, Suspense, useMemo, useRef, useState, type ReactNode } from 'react'
import { useVisibleClock } from './clock.ts'
import { Copy, Download, ExternalLink, FolderOpen, Maximize2, Brain, ChevronRight, CircleAlert, CircleCheck, Clock3, ListChecks, MessageCircleQuestion, Terminal, X } from 'lucide-react'
import type { Artifact, Decision, MessageBlock } from '@clef/contracts'
import { blockKey, sections } from './blocks.ts'
import { Lines } from './lines.tsx'
import { duration, labels, Surface, type Appearance } from './ui.tsx'
import { VirtualList } from './virtual.tsx'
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
  resolveFile?: (token: string) => string | undefined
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

type ImageActions = Pick<MessageProps, 'locale' | 'onOpenFile' | 'onRevealFile'>

function ImageFile({ image, locale, onOpenFile, onRevealFile }: ImageActions & { image: TurnImage }) {
  const t = labels(locale)
  const path = image.localPath
  return <>
    <span className="du-fill du-cut" title={image.ref}>{image.ref}</span>
    {path && onOpenFile && <button title={t('打开', 'Open')} aria-label={t('打开', 'Open')}
      onClick={() => onOpenFile(path)}><ExternalLink size={14}/></button>}
    {path && onRevealFile && <button title={t('在访达中显示', 'Show in Finder')} aria-label={t('在访达中显示', 'Show in Finder')}
      onClick={() => onRevealFile(path)}><FolderOpen size={14}/></button>}
  </>
}

export async function copyImage(img: HTMLImageElement) {
  await img.decode()
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth
  canvas.height = img.naturalHeight
  canvas.getContext('2d')!.drawImage(img,0,0)
  const blob = await new Promise<Blob>((resolve,reject) => canvas.toBlob(v => v ? resolve(v) : reject(), 'image/png'))
  await navigator.clipboard.write([new ClipboardItem({ 'image/png':blob })])
}

function Thumbnail({ image, locale, open, ...actions }: ImageActions & { image: TurnImage; open: () => void }) {
  const t = labels(locale)
  const ref = useRef<HTMLImageElement>(null)
  const [notice, notify] = useState('')
  const view = t('查看原图','View original')
  async function copy() {
    const img = ref.current!
    try {
      await copyImage(img)
      notify(t('已复制','Copied'))
    } catch { notify(t('复制失败','Copy failed')) }
  }
  return <div className="du-thumb" onMouseLeave={()=>notify('')}>
    <button type="button" onClick={open} aria-label={view}>
      <img ref={ref} loading="lazy" src={image.src} alt={image.summary ?? image.ref} />
    </button>
    <div className="du-image-tools">
      <ImageFile image={image} locale={locale} {...actions}/>
      <button type="button" onClick={open} title={view} aria-label={view}><Maximize2 size={14}/></button>
      <button type="button" onClick={copy} title={t('复制图片','Copy image')} aria-label={t('复制图片','Copy image')}><Copy size={14}/></button>
      <a download={image.ref.split('/').pop()||'image'} href={image.src} title={t('下载图片','Download')} aria-label={t('下载图片','Download')}><Download size={14}/></a>
      <small role="status">{notice}</small>
    </div>
  </div>
}

function Gallery({ images, locale, ...actions }: ImageActions & { images: readonly TurnImage[] }) {
  const t = labels(locale)
  const dialog = useRef<HTMLDialogElement>(null)
  const [selected, select] = useState<TurnImage>()
  return <div className="du-gallery" data-multiple={images.length>1}>
    {images.map(image => <Thumbnail {...actions} key={image.artifactId} image={image} locale={locale}
      open={() => { select(image); dialog.current!.showModal() }} />)}
    <dialog ref={dialog} aria-label={t('图片预览', 'Image preview')} onClose={() => select(undefined)}>
      {selected && <><header className="du-row">
        <ImageFile image={selected} locale={locale} {...actions} onOpenFile={actions.onOpenFile && (path => {
          dialog.current!.close()
          actions.onOpenFile!(path)
        })}/>
        <button aria-label={t('关闭', 'Close')} onClick={() => dialog.current!.close()}><X /></button>
      </header><img src={selected.src} alt={selected.summary ?? selected.ref} /></>}
    </dialog>
  </div>
}

export default function MessageBlocks({ afterText, blocks, tools, images, decisions, onDecision, onLink, resolveFile, onOpenFile, onRevealFile, ...appearance }: MessageProps) {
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
          <Markdown text={item.text} locale={locale} onLink={onLink} resolveFile={resolveFile} />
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
        <option value="final">{t('只看最终回复', 'Final answer only')}</option>
      </select>
    </header>}
    {shown.length > 80 ? <VirtualList count={shown.length} render={render} itemKey={key} /> : shown.map((_, i) => render(i))}
    {images?.length ? <Gallery onOpenFile={onOpenFile} onRevealFile={onRevealFile} images={images} locale={locale} /> : null}
    {decisions?.filter(d => d.state.status === 'pending').map(d =>
      <div key={d.requestId} className="du-row du-decision"><MessageCircleQuestion />
        <b>{t('待办', 'Pending')}</b><span className="du-fill">{d.prompt.text}</span>
        {onDecision && <button onClick={() => onDecision(d)}>{t('查看', 'Review')}<ChevronRight /></button>}
      </div>)}
  </Surface>
}
