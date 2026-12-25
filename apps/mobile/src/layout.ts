import { sizes } from './theme'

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

export function imageRow(count:number, width:number) {
  const visible = Math.min(count, 4)
  const side = Math.min([0,168,120,98,74][visible], (width - sizes.imageGap * (visible - 1)) / visible)
  return { visible, side, extra:count - visible }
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
