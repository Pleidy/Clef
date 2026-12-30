import type { AdminResult, ExternalTurn } from '@clef/contracts'
import { desktopContent } from '@clef/provider-admin'
import { recordedTurns } from '@clef/provider-admin/turns'

type Detail=Extract<AdminResult,{kind:'detail'}>

// Page only displayable text. Never serialize native events, local file handles or image data.
function text(turn:ExternalTurn){
  const fields=[turn.user]
  for(const item of turn.process){
    if(item.kind==='tool')fields.push(item.tool.name,item.tool.summary,item.output)
    else if(item.kind==='steps')fields.push(item.intro,...item.steps.map(s=>s.title))
    else if(item.kind==='question')fields.push(item.question.title,...item.question.options,item.question.answer)
    else fields.push(item.text)
  }
  for(const file of turn.files)fields.push(file.path,file.patch)
  for (const d of turn.deliveries ?? []) fields.push(d.caption,...d.files)
  fields.push(turn.answer,turn.error)
  if (turn.followUp) fields.push(turn.followUp.recap,turn.followUp.title,...turn.followUp.options)
  return fields.filter(Boolean).join('\n\n')
}

// Re-read long tool output only on demand. Share one bounded recording across page requests.
export function turnReader(expand:(page:Detail,start:number,end:number)=>Promise<Detail>) {
  let saved:{key:string,body:string}|undefined
  return async (detail:Detail,number:number,start:number)=>{
    const key=JSON.stringify([detail.session.driver,detail.session.nativeId,detail.revision,detail.session.updatedAt,number])
    let body=saved?.key===key ? saved.body : undefined
    if(body===undefined){
      const turns=(page:Detail)=>recordedTurns(page.messages.map(desktopContent),page.clearedAt,page.live?.active,page.session.driver,page.session.cwd,0,page.positions)
      const all=turns(detail)
      const index=all.findIndex(t=>t.number===number)
      let turn=all[index]
      if(!turn)throw Error('unknown-turn')
      if(!detail.copyAt && ['codex','claude'].includes(detail.session.driver) &&
          turn.process.some(p=>p.kind==='tool' && (p.outputLength??0)>(p.output?.length??0))){
        const page=await expand(detail,number,all[index+1]?.number ?? detail.messages.length)
        if(page.revision!==detail.revision)throw Error('stale-session')
        turn=turns(page)[index]
        if(!turn || turn.number!==number)throw Error('stale-session')
      }
      body=text(turn)
      saved=body.length<=8*1024*1024 ? {key,body} : undefined
    }
    let end=Math.min(start+16000,body.length)
    if(end<body.length && /[\uD800-\uDBFF]/.test(body[end-1]))end--
    return {text:body.slice(start,end),next:end<body.length?end:null}
  }
}
