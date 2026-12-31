import { isAbsolute, resolve } from 'node:path'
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

export function deliveredPaths(turns:ExternalTurn[],cwd:string) {
  const paths=new Map<string,string>()
  for(const turn of turns)for(const delivery of turn.deliveries ?? [])for(const path of delivery.files)
    if(isAbsolute(path) || isAbsolute(cwd))paths.set(path,resolve(cwd,path))
  return paths
}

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

function pageTurn(source:ExternalTurn,checklists:boolean,deliveries:boolean,before=source.process.length,lazy=false) {
  const turn:ExternalTurn={...source,process:[],files:[],error:source.error && clip(source.error,4096)}
  if (!deliveries) {
    delete turn.deliveries
    delete turn.followUp
  } else {
    // Keep cards independent of the 80-operation page. Never truncate a file
    // path to another valid path when bounding the payload.
    if (turn.followUp) {
      const q=turn.followUp
      turn.followUp={title:clip(q.title,2048),blocked:q.blocked,recap:q.recap && clip(q.recap,4096),
        options:q.options.slice(0,32).map(label=>clip(label,512))}
    }
    if (turn.deliveries) {
      let allowance=128*1024
      turn.deliveries=turn.deliveries.flatMap(item=>{
        const value={...item,caption:item.caption && clip(item.caption,4096),display:item.display?.slice(0,64)}
        const overhead=bytes({...value,files:[]})
        if (overhead>=allowance) return []
        let remaining=allowance-overhead
        const files=item.files.filter(path=>{
          const size=bytes(path)
          if (size>4096 || size>remaining) return false
          remaining-=size
          return true
        })
        if (!files.length) return []
        allowance=remaining
        return [{...value,files}]
      })
    }
  }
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
    const file=lazy ? {path:f.path,additions:f.additions,deletions:f.deletions} : {...f,path:clip(f.path,1024),patch:f.patch && clip(f.patch,4096)}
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
export async function turnPage(detail:Detail,offset=0,processTurn?:number,before?:number,remember?:(images:ExternalImage[])=>void,checklists=false,deliveries=false,prose=false) {
  const all=recordedTurns(detail.messages.map(m=>remember && m.role==='assistant' ? desktopContent(m) : withContent(m)),detail.clearedAt,
    detail.live?.active,detail.session.driver,detail.session.cwd,0,detail.positions)
  const lazy=!!detail.positions && !!remember
  const turns:ExternalTurn[]=[]
  let next:number|null
  if (processTurn!=null) {
    const source=all.find(t=>t.number===processTurn)
    if (source) turns.push(pageTurn(source,checklists,deliveries,before,lazy))
    next=source ? (before ?? source.processCount)-turns[0].process.length || null : null
  } else {
    let index=detail.positions ? all.length : Math.min(offset || all.length,all.length), remaining=1024*1024
    while (index>0 && turns.length<10) {
      const turn=pageTurn(all[index-1],checklists,deliveries,undefined,lazy)
      remaining-=bytes(turn)
      if (remaining<0 && turns.length) break
      turns.unshift(turn)
      index--
    }
    next=detail.positions ? index ? turns[0].number : detail.next : index || null
  }
  if (!remember) return {turns,next}

  const pictures:Record<number,Record<number,string[]>>={}
  const processes:Record<number,TurnProcess>={}
  const bodies:Record<number,{user?:string,answer?:string,followUp?:ExternalTurn['followUp'],exchanges?:Record<number,Item>}>={}
  const images:ExternalImage[]=[]
  for (const turn of turns) {
    const source=all.find(t=>t.number===turn.number)!
    const first=Math.min(before ?? turn.processCount,turn.processCount)-turn.process.length
    const refs:Record<number,string[]>={}
    const full=processTurn==null && (turn.omittedProcess || turn.process.some(p=>p.kind==='tool' && p.summaryLength))
    if (prose && processTurn==null) {
      if (turn.userLength) (bodies[turn.number] ??= {}).user=source.user
      if (turn.answerLength) (bodies[turn.number] ??= {}).answer=source.answer
      if (turn.followUp && JSON.stringify(turn.followUp)!==JSON.stringify(source.followUp))
        (bodies[turn.number] ??= {}).followUp=source.followUp
      for (const [i,item] of source.process.entries()) {
        if (item.kind!=='question' && item.kind!=='steer') continue
        const part=turn.process[i-first]
        if (!part || part.kind==='steer' && part.length || part.kind==='question' &&
            (part.titleLength || part.answerLength || part.optionLengths || part.optionCount!==part.question.options.length)) {
          const body=bodies[turn.number] ??= {}
          body.exchanges ??= {}
          body.exchanges[i]=item
        }
      }
    }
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
    if (full || prose && processTurn==null && turn.process.some(p=>p.kind==='commentary' && p.length)) {
      const complete=source.status==='completed' && !source.error && !source.process.some(p=>p.kind==='question' && !p.question.answer)
      const snapshot=recordedProcess(source,refs).snapshot(complete)
      processes[turn.number]=prose ? snapshot : boundProcess(snapshot)
    }
  }
  if (images.length) remember(images)
  const extra=Object.keys(pictures).length || Object.keys(processes).length || Object.keys(bodies).length ? {pictures,processes,...(prose && {bodies})} : undefined
  return {turns,next,extra}
}
