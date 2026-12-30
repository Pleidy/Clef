import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Paperclip, X, ZoomIn, ZoomOut } from 'lucide-react'
import type { Attachment } from './drafts.ts'
import { labels } from './ui.tsx'
import { useImageZoom } from './image-zoom.ts'
import './attachments.css'

export type Preview = (ref: string, original: boolean, digest?: string) => Promise<string>

function useImage(file: Attachment, preview?: Preview, original = false) {
  const [src, set] = useState<string | null>()
  useEffect(() => {
    let alive = true
    set(undefined)
    if (file.image && preview) void preview(file.id, original, file.digest).then(value => {
      if (alive) set(value)
    }, () => { if (alive) set(null) })
    else set(file.thumbnail ?? null)
    return () => { alive = false }
  }, [file.id, file.digest, preview, original])
  return src
}

function Thumbnail({ file, preview, open }: { file: Attachment; preview?: Preview; open(): void }) {
  const src = useImage(file, preview)
  const t = labels(undefined)
  if (!file.image || src === null) return <span className="attachment-name"><Paperclip size={14}/>{file.name}
    {file.image && <small>{t('原图缺失或格式不支持','Missing or unsupported image')}</small>}</span>
  return <button type="button" className="attachment-open" onClick={open} disabled={!src}>
    {src ? <img src={src} alt={file.name}/> : '…'}
  </button>
}

function Viewer({ file, preview, count, index, select, dismiss }: {
  file: Attachment; preview?: Preview; count: number; index: number; select(i: number): void; dismiss(): void
}) {
  const t = labels(undefined)
  const dialog = useRef<HTMLDialogElement>(null)
  const [scale, zoom] = useState(1)
  const image = useImageZoom(scale, 5, zoom)
  const src = useImage(file, preview, true)
  useEffect(() => { dialog.current?.showModal() }, [])
  function move(delta: number) { zoom(1); select((count + index + delta) % count) }
  return <dialog className="image-viewer" ref={dialog} aria-label={file.name} onClose={dismiss}
    onKeyDown={e => {
      e.stopPropagation()
      if (e.key === 'ArrowLeft') move(-1)
      if (e.key === 'ArrowRight') move(1)
    }}>
    <div>
      <button disabled={count < 2} onClick={() => move(-1)} aria-label={t('上一张','Previous')}><ChevronLeft/></button>
      <span>{index+1} / {count}　{file.name}</span>
      <button disabled={count < 2} onClick={() => move(1)} aria-label={t('下一张','Next')}><ChevronRight/></button>
      <button disabled={scale <= .5} onClick={() => zoom(Math.max(.5,scale-.5))} aria-label={t('缩小','Zoom out')}><ZoomOut/></button>
      <button onClick={() => zoom(1)}>{Math.round(scale*100)}%</button>
      <button disabled={scale >= 5} onClick={() => zoom(Math.min(5,scale+.5))} aria-label={t('放大','Zoom in')}><ZoomIn/></button>
      <button onClick={() => dialog.current?.close()} aria-label={t('关闭预览','Close preview')}><X/></button>
    </div>
    <section>{src ? <img ref={image} src={src} alt={file.name} style={{ width: scale*100+'%', height: scale*100+'%' }}/> :
      src === null ? t('无法读取原图','Image unavailable') : '…'}</section>
  </dialog>
}

export function Attachments({ files, preview, remove }: { files: Attachment[]; preview?: Preview; remove?(i: number): void }) {
  const t = labels(undefined)
  const images = files.filter(f => f.image)
  const [index, select] = useState<number>()
  if (!files.length) return null
  return <div className="attachment-strip">
    {files.map((file,i) => <div key={file.id + i} title={file.name}>
      <Thumbnail file={file} preview={preview} open={() => select(images.indexOf(file))}/>
      {remove && <button type="button" className="attachment-remove" aria-label={t('移除 ','Remove ') + file.name} onClick={() => remove(i)}><X size={13}/></button>}
    </div>)}
    {index != null && images[index] && <Viewer file={images[index]} {...{ preview, index, select }} count={images.length} dismiss={() => select(undefined)}/>}
  </div>
}
