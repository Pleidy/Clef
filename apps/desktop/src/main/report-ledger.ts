import type { SourceId } from '../metric-sources'
import { modelId } from './report-models'
import { duration } from './metric-speed'

export function zero(){
  return {requests:0,output:0,input:0,cachedInput:0,cacheWriteInput:0,reasoning:0,measuredOutput:0,measuredMs:0}
}
export type Delta=ReturnType<typeof zero>
export const fields=Object.keys(zero()) as (keyof Delta)[]
export type Counter={source:SourceId;model:string;total:Delta}
type Row=Pick<Delta,'input'|'output'|'cachedInput'|'cacheWriteInput'|'reasoning'>&{
  at:number;source:SourceId;key:string;model:unknown;provider?:unknown;start?:number;ms:number;partial:boolean
}
export function difference(rows:Counter[],base:Counter[]){
  const previous=new Map(base.map(r=>[r.source+':'+r.model,r.total]))
  return rows.flatMap(({source,model,total})=>{
    const before=previous.get(source+':'+model),delta=zero()
    for(const k of fields)delta[k]=Math.max(0,total[k]-(before?.[k]??0))
    return fields.some(k=>delta[k])?[{source,model,total:delta}]:[]
  })
}
// Worker memory only. SQLite replaces rows, so never reconstruct growth from it.
export class ReportLedger{
  private seen=new Map<string,{added:Delta;start?:number}|null>()
  private counters=new Map<string,Counter>()
  constructor(readonly since:number){}
  has(key:string){return this.seen.has(key)}
  exclude(key:string){
    if(this.seen.size>=65536)this.seen.delete(this.seen.keys().next().value!)
    this.seen.set(key,null)
  }
  snapshot(){return structuredClone([...this.counters.values()])}
  record(r:Row,now:number){
    let old=this.seen.get(r.key)
    if(old===null||r.at<now-120000||r.at<this.since){
      if(old===undefined&&r.at>this.since-900000)this.exclude(r.key)
      return
    }
    if(old===undefined){
      if(this.seen.size>=65536)this.seen.delete(this.seen.keys().next().value!)
      old={added:zero(),start:r.start??(r.ms?r.at-r.ms:undefined)}
      this.seen.set(r.key,old)
    }
    const ms=r.partial?0:old.start==null?r.ms:duration(old.start,r.at)
    const value:Delta={requests:1,input:r.input,output:r.output,cachedInput:r.cachedInput,cacheWriteInput:r.cacheWriteInput,
      reasoning:r.reasoning,measuredOutput:ms?r.output:0,measuredMs:ms}
    const model=modelId(r.model,r.provider),id=r.source+':'+model
    const counter=this.counters.get(id)??{source:r.source,model,total:zero()}
    for(const k of fields){
      const n=Math.trunc(value[k])
      if(Number.isSafeInteger(n)&&n>old.added[k]){
        counter.total[k]+=n-old.added[k]
        old.added[k]=n
      }
    }
    this.counters.set(id,counter)
  }
}
