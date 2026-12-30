import { createRoot } from 'react-dom/client'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Copy, Download, ExternalLink, FolderOpen, Maximize2, X, Grid2X2, Grid3X3, Images, Ellipsis, Minus, Plus } from 'lucide-react'
import { labels, Surface } from './ui.tsx'
import { useImageZoom } from './image-zoom.ts'
import type { MessageProps, TurnImage } from './messages.tsx'
import './gallery.css'

type ImageActions = Pick<MessageProps, 'locale' | 'onOpenFile' | 'onRevealFile'>
type GalleryProps = ImageActions & { images: readonly TurnImage[] }
const basename = (image:TurnImage)=>image.ref.split('/').pop() || image.summary || 'image'

export async function copyImage(img: HTMLImageElement) {
  await img.decode()
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth
  canvas.height = img.naturalHeight
  canvas.getContext('2d')!.drawImage(img,0,0)
  const blob = await new Promise<Blob>((resolve,reject) => canvas.toBlob(v => v ? resolve(v) : reject(), 'image/png'))
  await navigator.clipboard.write([new ClipboardItem({ 'image/png':blob })])
}

function PreviewImage({image,locale}: {image:TurnImage;locale?:ImageActions['locale']}) {
  const element = useRef<HTMLImageElement>(null)
  const [src,set] = useState(image.src)
  const [failed,fail]=useState(false)
  useLayoutEffect(()=>{
    const load = image.thumbnail
    if (!load) return
    let active=true
    set(image.src)
    const observer = new IntersectionObserver(([entry])=>{
      if (!entry.isIntersecting) return
      observer.disconnect()
      void load().then(url=>{if(active)set(url)},()=>{if(active && !image.src)fail(true)})
    })
    observer.observe(element.current!)
    return ()=>{active=false;observer.disconnect()}
  },[image.artifactId])
  if (failed) return <span className="du-photo-error">{labels(locale)('图片不可用','Image unavailable')}</span>
  return <img ref={element} loading="lazy" src={(image.thumbnail ? src : image.src) || undefined}
    onError={()=>fail(true)} alt={basename(image)}/>
}

function useImageActions(image:TurnImage,locale:ImageActions['locale'],current?:string) {
  const t=labels(locale)
  const [notice,report]=useState('')
  useEffect(()=>{
    if (!notice) return
    const timer=setTimeout(()=>report(''),2400)
    return ()=>clearTimeout(timer)
  },[notice])
  return {notice,async run(download:boolean) {
    try {
      const src=current || (image.original ? await image.original() : image.src || await image.thumbnail?.())
      if (!src) throw Error()
      if (download) {
        const link=document.createElement('a')
        link.download=basename(image)
        link.href=src
        link.click()
      } else {
        const full=new Image()
        full.src=src
        await copyImage(full)
        report(t('已复制','Copied'))
      }
    } catch { report(download?t('下载失败','Download failed'):t('复制失败','Copy failed')) }
  }}
}

function Thumbnail({ image, locale, open, onOpenFile, onRevealFile }: ImageActions & { image:TurnImage; open():void }) {
  const t=labels(locale)
  const path=image.localPath
  const menu=useRef<HTMLDivElement>(null)
  const more=useRef<HTMLButtonElement>(null)
  const {notice,run}=useImageActions(image,locale)
  const view=t('查看原图','View original'), copy=t('复制图片','Copy image'), save=t('下载图片','Download image')
  function toggle(){
    const pop=menu.current!
    if (pop.matches(':popover-open')) return pop.hidePopover()
    pop.showPopover()
    const r=more.current!.getBoundingClientRect()
    pop.style.left=Math.max(6,Math.min(innerWidth-pop.offsetWidth-6,r.right-pop.offsetWidth))+'px'
    pop.style.top=(r.bottom+pop.offsetHeight+8>innerHeight ? Math.max(6,r.top-pop.offsetHeight-4) : r.bottom+4)+'px'
    pop.querySelector('button')?.focus({preventScroll:true})
  }
  return <div className="du-thumb" onContextMenu={e=>{e.preventDefault();toggle()}}>
    <button type="button" className="du-photo" onClick={open} aria-label={view+' · '+basename(image)}>
      <PreviewImage image={image} locale={locale}/>
    </button>
    <div className="du-photo-actions">
      <button title={copy} aria-label={copy} onClick={()=>run(false)}><Copy size={15}/></button>
      <button title={save} aria-label={save} onClick={()=>run(true)}><Download size={15}/></button>
    </div>
    <div className="du-caption">
      <span className="du-fill du-cut" title={image.ref}>{basename(image)}</span>
      <button ref={more} aria-label={t('更多操作','More actions')} onClick={toggle} aria-haspopup="menu"><Ellipsis size={17}/></button>
    </div>
    <div popover="auto" className="du-photo-menu" ref={menu} onClick={()=>menu.current?.hidePopover()}>
      <button onClick={open}><Maximize2 size={15}/>{view}</button>
      {path && onOpenFile && <button onClick={()=>onOpenFile(path)}><ExternalLink size={15}/>{t('打开','Open')}</button>}
      {path && onRevealFile && <button onClick={()=>onRevealFile(path)}><FolderOpen size={15}/>{t('在访达中显示','Show in Finder')}</button>}
      <button onClick={()=>run(false)}><Copy size={15}/>{copy}</button>
      <button onClick={()=>run(true)}><Download size={15}/>{save}</button>
    </div>
    {notice && <small className="du-photo-toast" role="status">{notice}</small>}
  </div>
}

function Grid({images,locale,open,columns,all,...actions}:GalleryProps & {columns:number;all?:boolean;open(index:number):void}){
  return <div className="du-photo-grid" data-columns={columns} data-single={images.length===1}>
    {images.slice(0,all?images.length:columns*2).map((image,i)=>
      <Thumbnail key={image.artifactId+'-'+i} image={image} locale={locale} open={()=>open(i)} {...actions}/>)}
  </div>
}

function Viewer({images,locale,start,compact,close,...actions}:GalleryProps & {start:number;compact?:boolean;close():void}){
  const t=labels(locale)
  const [index,select]=useState(start)
  const [zoom,scale]=useState(0)
  const [source,set]=useState<{index:number;src:string}>()
  const dialog=useRef<HTMLDialogElement>(null)
  const strip=useRef<HTMLDivElement>(null)
  const picture=useImageZoom(zoom,400,scale,
    (view,img)=>100*Math.min(1,(view.clientWidth-120)/img.naturalWidth,(view.clientHeight-36)/img.naturalHeight))
  const selected=images[index]
  const load=selected?.original ?? (!selected?.src ? selected?.thumbnail : undefined)
  const src=source?.index===index ? source.src : load ? undefined : selected?.src
  const {notice,run}=useImageActions(selected,locale,src)
  const all=index<0
  const back=()=>start===-1 && !all ? select(-1) : dialog.current?.close()
  useLayoutEffect(()=>{dialog.current!.showModal()},[])
  useLayoutEffect(()=>{
    scale(0)
    // A click in the contact sheet removes its focused button. Restore
    // keyboard navigation to the dialog before the next key event.
    if (!dialog.current?.contains(document.activeElement)) dialog.current?.focus({preventScroll:true})
    strip.current?.querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest',inline:'nearest'})
    if (!load) return
    let active=true
    void load().then(src=>{if(active)set({index,src})},()=>{if(active)set({index,src:''})})
    return ()=>{active=false}
  },[index,load])
  const path=selected?.localPath
  const change=(direction:number)=>select((index+direction+images.length)%images.length)
  const adjust=(d:number)=>scale(Math.min(400,Math.max(10,(zoom || Math.round(100*(picture.current?.width||1)/(picture.current?.naturalWidth||1)))+d)))
  return <Surface className="du-gallery" locale={locale}>
    <dialog ref={dialog} className="du-photo-dialog" aria-label={all?t('全部图片','All images'):t('图片预览','Image preview')} onClose={close}
      onCancel={e=>{if(start===-1 && !all){e.preventDefault();select(-1)}}}
      onKeyDown={e=>{
        if(all)return
        if(e.key==='ArrowLeft')change(-1)
        if(e.key==='ArrowRight')change(1)
        if(e.key==='0')scale(0)
      }}>
      <header>
        <strong className="du-cut" title={selected?.ref}>{all?t('全部图片','All images'):basename(selected)}</strong>
        {images.length>1 && <small>{all?images.length:(index+1)+' / '+images.length}</small>}
        <span className="du-fill"/>
        {!all && <>
          <button disabled={!src} aria-label={t('缩小','Zoom out')} onClick={()=>adjust(-15)}><Minus size={15}/></button>
          <button onClick={()=>scale(0)}>{zoom?Math.round(zoom)+'%':t('适应','Fit')}</button>
          <button disabled={!src} aria-label={t('放大','Zoom in')} onClick={()=>adjust(15)}><Plus size={15}/></button>
          <button disabled={!src} aria-label={t('复制图片','Copy image')} onClick={()=>run(false)}><Copy size={15}/></button>
          <button disabled={!src} aria-label={t('下载图片','Download')} onClick={()=>run(true)}><Download size={15}/></button>
          {path && actions.onOpenFile && <button aria-label={t('打开','Open')} onClick={()=>{dialog.current!.close();actions.onOpenFile!(path)}}><ExternalLink size={15}/></button>}
          {path && actions.onRevealFile && <button aria-label={t('在访达中显示','Show in Finder')} onClick={()=>actions.onRevealFile!(path)}><FolderOpen size={15}/></button>}
        </>}
        <button aria-label={t('关闭','Close')} onClick={back}><X size={18}/></button>
      </header>
      {all ? <div className="du-all-images"><Grid all images={images} columns={4} locale={locale} open={select} {...actions}/></div> :
        <><div className="du-photo-stage">
          <div className="du-photo-window" key={index}>
            {src ? <img ref={picture} src={src} onError={()=>set({index,src:''})} alt={basename(selected)}
              data-fit={!zoom} style={zoom?{zoom:zoom/100}:undefined} onClick={()=>scale(zoom?0:100)}/> :
              <span role="status">{src===''?t('图片不可用','Image unavailable'):t('正在读取图片…','Loading image…')}</span>}
          </div>
          {images.length>1 && <>
            <button aria-label={t('上一张','Previous')} onClick={()=>change(-1)}><ChevronLeft size={19}/></button>
            <button aria-label={t('下一张','Next')} onClick={()=>change(1)}><ChevronRight size={19}/></button>
          </>}
          {notice && <small className="du-photo-toast" role="status">{notice}</small>}
        </div>
        {!compact && images.length>1 && <footer ref={strip}>
          {images.map((image,i)=><button key={i} title={basename(image)} aria-current={index===i} onClick={()=>select(i)}>
            <PreviewImage image={image} locale={locale}/></button>)}
        </footer>}</>}
    </dialog>
  </Surface>
}

export function Gallery({ images, compact, inline, ...actions }: GalleryProps & {compact?:boolean;inline?:number}) {
  const [columns,setColumns]=useState(3)
  const t=labels(actions.locale)
  function open(start:number){
    const host=document.body.appendChild(document.createElement('div'))
    const root=createRoot(host)
    root.render(<Viewer {...actions} images={images} start={start} compact={compact} close={()=>{root.unmount();host.remove()}}/>)
  }
  if (!images.length) return null
  if (inline!=null) return <button type="button" className="du-reply-image" onClick={()=>open(inline)}
    aria-label={t('查看原图','View original')+' · '+images[inline].summary}><PreviewImage key={images[inline].artifactId} image={images[inline]} locale={actions.locale}/></button>
  if (compact) return <div className="segment-images">
    {images.length>3 && <button onClick={()=>open(3)}>+{images.length-3}</button>}
    {images.slice(0,3).map((image,i)=><button key={image.artifactId+'-'+i} onClick={()=>open(i)}>
      <PreviewImage image={image} locale={actions.locale}/></button>)}
  </div>
  return <div className="du-gallery">
    {images.length>2 && <div className="du-photo-heading">
      <Images size={17}/><strong>{t(images.length+' 张图片',images.length+' images')}</strong><span className="du-fill"/>
      <div><button aria-label={t('两列大图','Two columns')} aria-pressed={columns===2} onClick={()=>setColumns(2)}><Grid2X2 size={15}/></button>
        <button aria-label={t('三列网格','Three columns')} aria-pressed={columns===3} onClick={()=>setColumns(3)}><Grid3X3 size={15}/></button></div>
      {images.length>columns*2 && <button onClick={()=>open(-1)}>{t('查看全部','View all')}<ChevronRight size={14}/></button>}
    </div>}
    <Grid images={images} columns={Math.min(columns,images.length)} open={open} {...actions}/>
  </div>
}
