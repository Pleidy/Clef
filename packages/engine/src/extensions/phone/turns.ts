import { viewedImage } from '../../files/preview.ts'
import { createHash } from 'node:crypto'
import { recordedProcess, type TurnProcess } from '@clef/product/process'
import type { AdminResult, ExternalImage, ExternalTurn } from '@clef/contracts'
import { desktopContent, photoSource, withContent } from '@clef/provider-admin'
import { recordedTurns, toolImages, turnChecklist } from '@clef/provider-admin/turns'
import { boundProcess } from './process.ts'
import { clip } from '../../projections/operation.ts'

type Detail = Extract<AdminResult,{kind:'detail'}>
type Item = ExternalTurn['process'][number]
const bytes = (item:unknown)=>Buffer.byteLength(JSON.stringify(item))+1

function bounded(item:Item):Item {
  if (item.kind==='tool') {
    const {tool,output}=item
    const tail=output && clip(output.slice(-2048).trimEnd().split('\n').slice(-6).join('\n'),960)
    const summary=clip(tool.summary,800)
    return {...item,tool:{...tool,name:clip(tool.name,128),summary},output:tail,
      summaryLength:summary!==tool.summary?tool.summary.length:undefined,outputLength:item.outputLength ?? (tail!==output?output?.length:undefined)}
  }
  if (item.kind==='steps') return {...item,total:item.steps.length,steps:item.steps.slice(0,80).map(s=>{
    const title=clip(s.title,512)
    return {...s,title,length:title!==s.title?s.title.length:undefined}
  })}
  if (item.kind==='question') {
    const q=item.question
    const title=q.title && clip(q.title,800),answer=q.answer && clip(q.answer,4096)
    const options=q.options.slice(0,80).map(s=>clip(s,512))
    return {...item,question:{title,options,answer},titleLength:title!==q.title?q.title?.length:undefined,
      answerLength:answer!==q.answer?q.answer?.length:undefined,optionCount:q.options.length,
      optionLengths:options.some((o,i)=>o!==q.options[i])?options.map((_,i)=>q.options[i].length):undefined}
  }
  if (item.kind==='steer') {
    const text=clip(item.text,256*1024)
    return {...item,text,length:text!==item.text?item.text.length:undefined}
  }
  const text=clip(item.text,item.kind==='thinking'?4096:8000)
  return {...item,text,length:text!==item.text?item.text.length:undefined,outputFile:item.outputFile && clip(item.outputFile,1024)}
}

function pageTurn(source:ExternalTurn,checklists:boolean,before=source.process.length) {
  const turn:ExternalTurn={...source,process:[],files:[],error:source.error && clip(source.error,4096)}
  for (const key of ['user','answer'] as const) {
    const value=source[key]
    if (!value) continue
    turn[key]=clip(value,256*1024)
    if (turn[key]!==value) turn[key==='user'?'userLength':'answerLength']=value.length
  }
  let remaining=1024*1024-bytes(turn)-256
  if (remaining<512*1024) {
    if (source.user) {turn.user=clip(source.user,32768);turn.userLength=source.user.length}
    if (source.answer) {turn.answer=clip(source.answer,32768);turn.answerLength=source.answer.length}
    remaining=1024*1024-bytes(turn)-256
  }
  let operations=0
  for (let i=Math.min(before,source.process.length)-1;i>=0 && turn.process.length<80;i--) {
    const entry=source.process[i]
    const item=checklists && entry.kind==='steps' ? {...entry,...turnChecklist.get(source)} : bounded(entry)
    const size=bytes(item)
    if (size>remaining) break
    remaining-=size
    turn.process.unshift(item)
    if (item.kind==='tool') operations++
  }
  for (const f of source.files.slice(0,80)) {
    const file={...f,path:clip(f.path,1024),patch:f.patch && clip(f.patch,4096)}
    remaining-=bytes(file)
    if (remaining<0) break
    turn.files.push(file)
  }
  turn.omittedProcess=source.processCount-turn.process.length
  turn.omittedOperations=source.operations-operations
  turn.omittedFiles=source.fileCount-turn.files.length
  return turn
}

// Only process/ requests opt into desktop ordering and tool metadata. The v31 turn schema stays unchanged.
export async function turnPage(detail:Detail,offset=0,processTurn?:number,before?:number,remember?:(images:ExternalImage[])=>void,checklists=false) {
  const all=recordedTurns(detail.messages.map(m=>remember && m.role==='assistant' ? desktopContent(m) : withContent(m)),detail.clearedAt,
    detail.live?.active,remember ? detail.session.driver : undefined)
  const turns:ExternalTurn[]=[]
  let next:number|null
  if (processTurn!=null) {
    const source=all.find(t=>t.number===processTurn)
    if (source) turns.push(pageTurn(source,checklists,before))
    next=source ? (before ?? source.processCount)-turns[0].process.length || null : null
  } else {
    let index=Math.min(offset || all.length,all.length), remaining=1024*1024
    while (index>0 && turns.length<10) {
      const turn=pageTurn(all[index-1],checklists)
      remaining-=bytes(turn)
      if (remaining<0 && turns.length) break
      turns.unshift(turn)
      index--
    }
    next=index || null
  }
  if (!remember) return {turns,next}

  const pictures:Record<number,Record<number,string[]>>={}
  const processes:Record<number,TurnProcess>={}
  const images:ExternalImage[]=[]
  for (const turn of turns) {
    const source=all.find(t=>t.number===turn.number)!
    const first=Math.min(before ?? turn.processCount,turn.processCount)-turn.process.length
    const refs:Record<number,string[]>={}
    const full=processTurn==null && (turn.omittedProcess || turn.process.some(p=>p.kind==='tool' && p.summaryLength))
    const start=full ? 0 : first
    for (let i=start; i<first+turn.process.length; i++) {
      const item=source.process[i]
      if (item.kind!=='tool') continue
      const keys:string[]=[]
      for (const image of toolImages.get(item.tool) ?? []) {
        const inline=photoSource.get(image)
        if (!inline) continue
        const file=createHash('sha256').update(image.file).digest('hex')+'.'+image.name.split('.').at(-1)
        const asset={file,name:'图片.'+file.split('.').at(-1)}
        photoSource.set(asset,inline)
        images.push(asset)
        keys.push(file)
      }
      if (item.tool.name==='view_image' && item.tool.status==='done' && await viewedImage(detail.session.cwd,item.tool.summary)) keys.push(item.tool.summary)
      if (!keys.length) continue
      refs[i]=keys
      if (i>=first) (pictures[turn.number] ??= {})[i-first]=keys
    }
    if (full) {
      const complete=source.status==='completed' && !source.error && !source.process.some(p=>p.kind==='question' && !p.question.answer)
      processes[turn.number]=boundProcess(recordedProcess(source,refs).snapshot(complete))
    }
  }
  if (images.length) remember(images)
  const extra=Object.keys(pictures).length || Object.keys(processes).length ? {pictures,processes} : undefined
  return {turns,next,extra}
}
