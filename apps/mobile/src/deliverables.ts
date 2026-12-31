import type { PhoneActivity, PhoneExternal } from '@clef/contracts'
import type { Client } from './client'
import type { Session } from './tasks'
import { fileTarget, historyTurns, inlinePath, matchesPath } from './reading'

type Asset=PhoneActivity['assets'][number]
export type Deliverable={name:string,path?:string,image:boolean,asset?:Asset,index?:number}
export type Delivery={session:string,title:string,turn:string,at:number,files:Deliverable[]}
type Summary={turnId:string,at?:number,result?:string}

function paths(text:string){
  const links:string[]=[]
  const rest=text.replace(/!?\[[^\]]*\]\(([^)\n]+)\)|`([^`\n]+)`/g,(_,href,code)=>{
    links.push(href?.split(/\s+["']/)[0] ?? code)
    return ''
  })
  return [...links,...rest.match(inlinePath) ?? []].flatMap(value=>{
    const path=fileTarget(value)?.path
    return path && /\.(png|jpe?g|webp|heic|gif|pdf|docx?|xlsx?|pptx?|md|txt|csv|html?|svg|json|zip|mp[34]|mov|wav|rtf|m4a)$/i.test(path)?[path]:[]
  })
}

export function deliveries(row:Session,activities?:Iterable<PhoneActivity>,external?:PhoneExternal,summaries:Summary[]=[]){
  const groups=new Map<string,Delivery>()
  function add(turn:string,at:number|undefined,path?:string,asset?:Asset,index?:number){
    const group:Delivery=groups.get(turn) ?? {turn,session:row.session,title:row.title,at:at ?? row.updatedAt ?? row.startedAt ?? 0,files:[]}
    const name=asset?.name ?? path!.split('/').at(-1)!
    if(group.files.some(f=>path ? f.path===path || f.asset && matchesPath(f.asset,path) : f.asset?.id===asset?.id))return
    group.files.push({path,name,asset,index,image:!!asset?.image || /\.(png|jpe?g|webp|heic|gif)$/i.test(name)})
    groups.set(turn,group)
  }
  for(const a of activities ?? [])a.assets.forEach((asset,index)=>{
    if(!asset.input && asset.purpose!=='process')add(a.turnId,a.endedAt ?? a.startedAt,asset.path,asset,index)
  })
  if(external)for(const turn of historyTurns(external)){
    for(const delivery of turn.deliveries ?? [])for(const path of delivery.files)
      add(String(turn.number),turn.endedAt ?? turn.startedAt,path)
  }
  for(const t of summaries)if(t.result)for(const path of paths(t.result))add(t.turnId,t.at,path)
  return [...groups.values()]
}

export async function recentDeliveries(client:Client,row:Session,signal:AbortSignal){
  const session=row.session
  if(row.external)return deliveries(row,undefined,await client.history(session,0,undefined,undefined,undefined,signal))
  const {turns}=await client.tool({kind:'info',session},false,signal)
  const groups=deliveries(row,undefined,undefined,turns)
  if(!groups.length)return groups
  const candidates=[...new Set(groups.flatMap(g=>g.files.map(f=>f.path!)))]
  const result=await client.tool({kind:'paths',session,paths:candidates},false,signal)
  const found=new Set(result.paths)
  for(const group of groups)group.files=group.files.filter(f=>found.has(f.path))
  return groups.filter(g=>g.files.length)
}
