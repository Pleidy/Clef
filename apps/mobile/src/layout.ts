import { sizes } from './theme'

export function composerInset(bottom:number) {
  return Math.max(8,bottom-4)
}

type Point = {x:number,y:number}
type Insets = {left:number,right:number,top:number,bottom:number}
export type BubbleFrame = Point & {width:number,height:number}
export type MessageAnchor = {message:Point,bubble?:BubbleFrame,bars?:{top:number,bottom:number}}
export type ChatAnchor = MessageAnchor | {barHeight:number}
export type MenuAnchor = (Point & {before?:number,after?:number}) | ChatAnchor

// Keep the menu clear of the navigation bar, composer and selected message.
export function chatRegion(anchor:ChatAnchor,height:number,safe:Insets) {
  const top=safe.top+sizes.nav
  const inset=composerInset(safe.bottom)
  if ('barHeight' in anchor) {
    const end=height-inset-anchor.barHeight
    return {top,end,before:end,after:end}
  }
  const start=Math.max(safe.top,anchor.bars?.top ?? top)
  const end=height-Math.max(safe.bottom,anchor.bars?.bottom ?? inset+sizes.capsule+sizes.model)
  const {bubble,message}=anchor
  const before=bubble?.y ?? message.y-20
  const after=bubble ? bubble.y+bubble.height : message.y+20
  return {top:start,end,before,after}
}

export function menuPlacement(anchor:MenuAnchor, width:number, height:number,
  safe:Insets,contentWidth=width,contentHeight=sizes.tap) {
  if ('barHeight' in anchor) {
    const menuWidth=Math.min(420,width-safe.left-safe.right-2*sizes.margin)
    const bottom=Math.min(composerInset(safe.bottom)+anchor.barHeight+8,height-safe.top-sizes.tap-8)
    return {left:safe.left+sizes.margin,width:menuWidth,bottom,maxHeight:height-safe.top-bottom-8}
  }
  const message='message' in anchor
  const point=message ? anchor.message : anchor
  const bubble=message && anchor.bubble
  const margin=message ? sizes.margin : 12
  const minX=safe.left+margin, maxX=width-safe.right-margin
  const menuWidth=Math.min(contentWidth,maxX-minX)
  const center=bubble ? bubble.x+bubble.width/2 : point.x
  const left=Math.max(minX,Math.min(maxX-menuWidth,center-menuWidth/2))
  const area=message ? chatRegion(anchor,height,safe) :
    {top:safe.top,end:height-safe.bottom,before:anchor.before ?? point.y-20,after:anchor.after ?? point.y+20}
  let {before,after}=area
  const gap=contentHeight+8
  if (bubble && before-area.top<gap && area.end-after<gap) {
    before=point.y-20
    after=point.y+20
  }
  const above=before-gap
  const start=Math.min(area.top,height-safe.bottom-contentHeight)
  const top=Math.max(start,Math.min(area.end-contentHeight,above>=area.top ? above : after+8))
  return {left,width:menuWidth,top,height:contentHeight}
}

export function titleWidth(width:number, grouped:boolean) {
  return Math.max(0, width - 2 * (sizes.margin + (grouped ? sizes.navGroup : sizes.tap) + 8))
}

export function readingSpace(top:number, bottom:number, retained=0) {
  return { start:top ? top + 25 : 8, end:Math.max(retained,bottom ? bottom + 12 : 0), arrow:bottom + 12 }
}

// FlashList adds the header itself. Saved insets are relative to the visible reading area.
export function anchorOffset(start:number, inset = 0) {
  return inset - start
}

export function imageGrid(count:number, width:number) {
  const visible=Math.min(count,9)
  const columns=count===4 ? 2 : Math.max(1,Math.min(3,count))
  const side=Math.floor(Math.min([0,168,120,98][columns],(width-sizes.imageGap*(columns-1))/columns))
  return {visible,side,extra:count-visible,columns}
}

export function draftRow(widths:number[], available:number) {
  let used = 0
  let visible = 0
  for (const width of widths) {
    const more = visible + 1 < widths.length
    if (visible === 3 && more || used + width + (more ? sizes.draftGap + sizes.draft : 0) > available) break
    visible++
    used += width + sizes.draftGap
  }
  return { visible, extra:widths.length - visible }
}

export function modelWidth(available:number, suffix:number) {
  return Math.max(0, available - sizes.modelInset - suffix)
}

export function fileReference(line:string) {
  return /^[ \t]*@"(\/[^"\r\n]*[^/"\r\n])"[ \t]*$/.exec(line)?.[1]
}

export function fileSections(text:string) {
  const sections:{text:string,path?:string}[]=[]
  let start=0, fence=''
  for(const match of text.matchAll(/^.*$/gm)) {
    const line=match[0]
    const marker=/^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if(marker){
      if(!fence)fence=marker
      else if(marker.startsWith(fence))fence=''
    }
    if(fence)continue
    const path=fileReference(line)
    if(!path)continue
    const before=text.slice(start,match.index).trimEnd()
    if(before)sections.push({text:before})
    sections.push({text:line,path})
    start=match.index+line.length
    if(text[start]==='\r')start++
    if(text[start]==='\n')start++
  }
  if(start<text.length)sections.push({text:text.slice(start)})
  return sections
}

export function foldPosition(offset:number, before:number, after:number) {
  const target=offset+after-before
  return {offset:Math.max(0,target),padding:Math.max(0,-target)}
}

export function shouldFold(following:boolean,modal:boolean,expanded:boolean) {
  return following && !modal && !expanded
}

export function uploadDiameter(width:number,height:number) {
  return Math.min(width,height)<92 ? 34 : 42
}
