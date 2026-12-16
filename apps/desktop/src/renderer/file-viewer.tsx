import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Copy, ExternalLink, FolderOpen, Markdown, RefreshCw, X } from '@clef/desktop-ui'
import type { LocalFile } from '../ports'
import { ensureRightWidth } from './layout'
import { fileUrl } from './turn-files'
import { t } from './language'
import './file-viewer.css'

const CodePreview = lazy(() => import('./files').then(m => ({ default: m.CodePreview })))

export function imageHref(dir: string, src: string) {
  const url = new URL(src, fileUrl(dir + '/'))
  if (url.protocol === 'file:' && !url.host) return url.href
}

export function viewKind(file: LocalFile, source: boolean) {
  return source && (file.kind === 'markdown' || file.kind === 'html') ? 'text' : file.kind
}

export function useFileViewer(panel?: (show: boolean) => void, externalId?: string) {
  const [tabs, setTabs] = useState<string[]>([])
  const [active, select] = useState<string>()
  function open(href: string) {
    if (!/^file:\/\//i.test(href)) return void window.clef.openLink(href)
    setTabs(current => {
      const index = current.findIndex(url => url.split('#')[0] === href.split('#')[0])
      return index < 0 ? [...current, href] : current.with(index, href)
    })
    select(href)
    panel?.(true)
  }
  function back() {
    select(undefined)
    if (matchMedia('(max-width: 1080px)').matches) panel?.(false)
  }
  function close(href: string) {
    const remaining = tabs.filter(url => url !== href)
    setTabs(remaining)
    if (active === href) {
      if (remaining.length) select(remaining[Math.min(tabs.indexOf(href), remaining.length - 1)])
      else back()
    }
  }
  return { externalId, tabs, active, open, close, back, select }
}

export type Viewer = ReturnType<typeof useFileViewer>

function InlineImage({ href, alt, externalId }: { href?: string; alt: string; externalId?: string }) {
  const [src, set] = useState<string>()
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (!href) return
    let active = true
    void window.clef.readLocalFile({ href, externalId }).then(file => {
      if (active && file.kind === 'image') set(file.src)
    }, () => set(undefined))
    return () => { active = false }
  }, [href, externalId])
  return src ? <>
    <img className="viewer-inline" src={src} alt={alt} onClick={() => dialog.current!.showModal()}/>
    <dialog className="viewer-zoom" ref={dialog} onClick={() => dialog.current!.close()}><img src={src} alt={alt}/></dialog>
  </> : alt
}

export function FileViewer({ viewer, children, onReadError }: { viewer: Viewer; children: ReactNode; onReadError?(): void }) {
  const { active, tabs, select, close, back } = viewer
  useLayoutEffect(() => {
    if (active) {
      ensureRightWidth()
      document.querySelector('.viewer-tabs [aria-current=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }, [active])
  if (!tabs.length) return children
  return <>
    <div className="viewer-tabs">
      <div>{tabs.map(url => {
        const path = decodeURIComponent(new URL(url).pathname)
        return <span key={url} aria-current={url === active}>
          <button className="clip" title={path} onClick={() => select(url)}>{path.split('/').at(-1)}</button>
          <button title={t('关闭文件', 'Close file')} onClick={() => close(url)}><X size={13}/></button>
        </span>
      })}</div>
      {active && <button title={t('返回右栏', 'Back to panel')} onClick={back}><X size={16}/></button>}
    </div>
    {active ? <Document key={active} href={active} viewer={viewer} onReadError={onReadError}/> : children}
  </>
}

function Document({ href, viewer, onReadError }: { href: string; viewer: Viewer; onReadError?(): void }) {
  const { externalId, open, close } = viewer
  const [file, set] = useState<LocalFile>()
  const [source, toggle] = useState(false)
  const [revision, refresh] = useState(0)
  const [zoom, scale] = useState(0)
  const [message, report] = useState('')
  const image = useRef<HTMLImageElement>(null)
  useEffect(() => {
    let active = true
    void window.clef.readLocalFile({ href, externalId }).then(result => {
      if (active) set(result)
    }, () => {
      if (!active) return
      if (onReadError) return onReadError()
      if (externalId) {
        close(href)
        void window.clef.openLink(href)
      } else report(t('文件未获授权或无法读取', 'File not authorized or unavailable'))
    })
    return () => { active = false }
  }, [href, externalId, revision])
  async function copy() {
    try {
      const { copyImage } = await import('@clef/desktop-ui/messages')
      await copyImage(image.current!)
      report(t('已复制', 'Copied'))
    } catch { report(t('复制失败', 'Copy failed')) }
  }
  if (!file) return <p className="viewer-note">{message || t('正在读取…', 'Loading…')}</p>
  const browser = file.kind === 'html'
  const external = browser ? t('在浏览器中打开', 'Open in browser') : t('外部打开', 'Open externally')
  const finder = t('在访达中显示', 'Show in Finder')
  const binary = file.kind === 'binary'
  return <div className="file-viewer">
    <div className="viewer-tools">
      <b className="clip stretch" title={file.path}>{file.name}</b>
      {(browser || file.kind === 'markdown') && <>
        <button aria-pressed={!source} onClick={() => toggle(false)}>{t('预览', 'Preview')}</button>
        <button aria-pressed={source} onClick={() => toggle(true)}>{t('源码', 'Source')}</button>
      </>}
      {file.kind === 'image' && <>
        <select value={zoom} aria-label={t('缩放', 'Zoom')} onChange={e => scale(Number(e.target.value))}>
          <option value={0}>{t('适应宽度', 'Fit width')}</option>
          {[50, 75, 100, 125, 150, 200, 250, 300].map(n => <option key={n} value={n}>{n}%</option>)}
        </select>
        <button title={t('复制图片', 'Copy image')} onClick={copy}><Copy size={15}/></button>
      </>}
      <button title={t('刷新', 'Refresh')} onClick={() => { set(undefined); report(''); refresh(revision + 1) }}><RefreshCw size={15}/></button>
      <button title={external} onClick={() => window.clef.openLink(href)}><ExternalLink size={15}/>{binary && external}</button>
      <button title={finder} onClick={() => window.clef.revealLocalFile({ href, externalId })}><FolderOpen size={15}/>{binary && finder}</button>
    </div>
    {message && <output>{message}</output>}
    <Suspense>
      {viewKind(file, source) === 'text' && 'text' in file ?
        <div className="file-preview"><div className="file-code">
          <CodePreview path={file.path} text={file.text} line={file.kind === 'text' ? file.line : undefined}/>
        </div></div> :
        file.kind === 'html' ? <iframe sandbox="allow-scripts" src={file.previewUrl} title={file.name}/> :
        file.kind === 'markdown' ? <div className="viewer-markdown du">
          <Markdown text={file.text} onLink={open} locale={document.documentElement.lang === 'en' ? 'en' : 'zh-CN'}
            renderImage={(src, alt) => <InlineImage href={imageHref(file.dir, src)} alt={alt} externalId={externalId}/>}/>
        </div> :
        file.kind === 'image' ? <div className="viewer-image">
          <img ref={image} src={file.src} alt={file.name} style={zoom ? { zoom: zoom / 100 } : { width: '100%' }}/>
        </div> : <p className="viewer-note">{t('二进制或超大文件', 'Binary or oversized file')} · {file.size.toLocaleString()} B</p>}
    </Suspense>
  </div>
}
