import { createRoot } from 'react-dom/client'
import { lazy, Suspense, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useVisibleClock } from './clock.ts'
import { Copy, Download, ExternalLink, FolderOpen, Maximize2, Brain, ChevronRight, CircleAlert, CircleCheck, Clock3, ListChecks, MessageCircleQuestion, Terminal, X } from 'lucide-react'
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

function PreviewImage({image,ref}: {image:TurnImage;ref?:React.RefObject<HTMLImageElement|null>}) {
  const local = useRef<HTMLImageElement>(null)
  const element = ref ?? local
  const [src,set] = useState(image.src)
  useLayoutEffect(()=>{
    const load = image.thumbnail
    if (!load) return
    const observer = new IntersectionObserver(([entry])=>{
      if (!entry.isIntersecting) return
      observer.disconnect()
      void load().then(set)
    })
    observer.observe(element.current!)
    return ()=>observer.disconnect()
  },[image.artifactId])
  return <img ref={element} loading="lazy" src={(image.thumbnail ? src : image.src) || undefined} alt={image.summary ?? image.ref}/>
}

function Thumbnail({ image, locale, open, ...actions }: ImageActions & { image: TurnImage; open: () => void }) {
  const t = labels(locale)
  const ref = useRef<HTMLImageElement>(null)
  const [notice, notify] = useState('')
  const view = t('查看原图','View original')
  async function copy() {
    const img = ref.current!
    try {
      if (image.original) {
        const original = new Image()
        original.src = await image.original()
        await copyImage(original)
      } else await copyImage(img)
      notify(t('已复制','Copied'))
    } catch { notify(t('复制失败','Copy failed')) }
  }
  return <div className="du-thumb" onMouseLeave={()=>notify('')}>
    <button type="button" onClick={open} aria-label={view}>
      <PreviewImage ref={ref} image={image}/>
    </button>
    <div className="du-image-tools">
      <ImageFile image={image} locale={locale} {...actions}/>
      <button type="button" onClick={open} title={view} aria-label={view}><Maximize2 size={14}/></button>
      <button type="button" onClick={copy} title={t('复制图片','Copy image')} aria-label={t('复制图片','Copy image')}><Copy size={14}/></button>
      <a download={image.ref.split('/').pop()||'image'} href={image.src} onClick={async e => {
        if (!image.original) return
        e.preventDefault()
        const link = document.createElement('a')
        link.download = e.currentTarget.download
        link.href = await image.original()
        link.click()
      }} title={t('下载图片','Download')} aria-label={t('下载图片','Download')}><Download size={14}/></a>
      <small role="status">{notice}</small>
    </div>
  </div>
}

type GalleryProps = ImageActions & { images: readonly TurnImage[] }

function ImagePreview({ images, locale, start, dismiss, ...actions }: GalleryProps & { start: number; dismiss(): void }) {
  const t = labels(locale)
  const [index, select] = useState(start)
  const selected = images[index]
  const load = selected.original
  const [source, set] = useState<{ index: number; src: string }>()
  useLayoutEffect(() => {
    if (!load) return
    let active = true
    void load().then(src => { if (active) set({index, src}) })
    return () => { active = false }
  }, [load, index])
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => dialog.current!.showModal(), [])
  return <Surface className="du-gallery" locale={locale}>
    <dialog ref={dialog} aria-label={t('图片预览', 'Image preview')} onClose={dismiss} onKeyDown={e => {
      if (e.key === 'ArrowLeft') select((index + images.length - 1) % images.length)
      if (e.key === 'ArrowRight') select((index + 1) % images.length)
    }}>
      <header className="du-row">
        <ImageFile image={selected} locale={locale} {...actions} onOpenFile={actions.onOpenFile && (path => {
          dialog.current!.close()
          actions.onOpenFile!(path)
        })}/>
        {images.length > 1 && <small>{index + 1} / {images.length}</small>}
        <button aria-label={t('关闭', 'Close')} onClick={() => dialog.current!.close()}><X /></button>
      </header><img src={source?.index === index ? source.src : selected.src || undefined} alt={selected.summary ?? selected.ref} />
    </dialog>
  </Surface>
}

export function Gallery({ images, compact, ...actions }: GalleryProps & {compact?: boolean}) {
  function open(start: number) {
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    root.render(<ImagePreview {...actions} images={images} start={start} dismiss={() => {
      root.unmount()
      host.remove()
    }}/>)
  }
  if (compact) return <div className="segment-images">
    {images.length > 3 && <button onClick={() => open(3)}>+{images.length-3}</button>}
    {images.slice(0,3).map((image,i) => <button key={image.artifactId} onClick={() => open(i)}>
      <PreviewImage image={image}/>
    </button>)}
  </div>
  return <div className="du-gallery" data-multiple={images.length>1}>
    {images.map((image, i) => <Thumbnail {...actions} key={image.artifactId} image={image} open={() => open(i)}/>)}
  </div>
}

export default function MessageBlocks({ afterText, blocks, tools, images, decisions, onDecision, onLink, resolveFile, onOpenFile, onRevealFile, ...appearance }: MessageProps) {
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
