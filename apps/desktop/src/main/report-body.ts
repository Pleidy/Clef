import { sourceIds,type SourceId } from '../metric-sources'
import { sourceName,type Sections,type Service } from '../report'
import { windowSpeed,type SpeedTrace } from './metric-speed'
import { difference,fields,zero,type Counter } from './report-ledger'
import { modelId } from './report-models'
import { identity } from './report-protocol'
import type { Ticket } from './report-schedule'

export type Agent={source:SourceId;at:number;phase?:string;model?:string;provider?:string}
export type Sample={
  counters:Counter[];traces:SpeedTrace[];agents:Agent[];network:boolean;error?:boolean
  traffic?:{at:number;ms:number;rows:{source:SourceId;rx:number;tx:number}[]}
}
export type Metrics={reporting:(since?:number)=>void;sample:()=>Sample}
const order=sourceIds.map(sourceName)
const tenth=(n:number)=>Math.round(n*10)/10
const share=(n:number)=>Math.round(n*1000)/1000
const redline=2000
const levels=[0,.5,...[.02,.03,.04,.06,.08,.12,.17,.24,.34,.5,.7,1].map(n=>redline*n)]
function group(){
  return {output:0,total:0,estimated:0,agents:{generating:0,tools:0,active:0},delta:zero()}
}
function rates(g:ReturnType<typeof group>){
  return {outputTokS:tenth(g.output),totalTokS:tenth(g.total),estimatedShare:g.output?share(g.estimated/g.output):0}
}
function model(id:string){
  return {id,sources:[] as string[],requests:0,output:0,measuredOutput:0,measuredMs:0,generating:0}
}
function add(dest:ReturnType<typeof model>,from:Pick<Counter['total'],'requests'|'output'|'measuredOutput'|'measuredMs'>,sources:string[],generating=0){
  dest.sources=[...new Set([...dest.sources,...sources])].sort((a,b)=>order.indexOf(a)-order.indexOf(b))
  for(const k of ['requests','output','measuredOutput','measuredMs'] as const)dest[k]+=from[k]
  dest.generating+=generating
}
export function measure(s:Sample,now:number){
  const all=group(),groups=new Map<SourceId,ReturnType<typeof group>>()
  function get(source:SourceId){
    if(!groups.has(source))groups.set(source,group())
    return groups.get(source)!
  }
  for(const trace of s.traces){
    if(!trace.source)continue
    const output=windowSpeed(trace,now),total=windowSpeed(trace,now,true)
    for(const g of [get(trace.source),all]){
      g.output+=output.rate
      g.estimated+=output.estimatedRate
      g.total+=total.rate
    }
  }
  const generating:Agent[]=[]
  for(const a of s.agents){
    if(now-a.at>600000)continue
    const phase=now-a.at>300000?undefined:a.phase
    for(const g of [get(a.source),all]){
      g.agents.active++
      if(phase==='generating')g.agents.generating++
      if(phase==='tool')g.agents.tools++
    }
    if(phase==='generating')generating.push(a)
  }
  return {all,get,groups,generating,active:!!(all.output||all.agents.generating||all.agents.tools)}
}
type Bytes={rx:number;tx:number}
const bytes=():Bytes=>({rx:0,tx:0})
export class ReportWindow{
  private base:Counter[]=[]
  private last:Counter[]=[]
  private peak={outputTokS:0,totalTokS:0}
  private level=0
  private changed=-Infinity
  constructor(private trafficAt=0){}
  private sums=new Map<SourceId,Bytes>()
  private top:Bytes|undefined
  discard(s:Pick<Sample,'counters'>){
    this.base=s.counters
    this.peak={outputTokS:0,totalTokS:0}
    this.sums.clear()
    this.top=undefined
  }
  tick(s:Sample,wall:number,t:number,traffic:boolean){
    const {all,active}=measure(s,wall)
    this.peak.outputTokS=Math.max(this.peak.outputTokS,all.output)
    this.peak.totalTokS=Math.max(this.peak.totalTokS,all.total)
    const level=levels.findLastIndex((min,i)=>all.output>=min*(i<=this.level ? .9 : 1))
    if(level!==this.level&&t-this.changed>=800){this.level=level;this.changed=t}
    if(s.traffic&&s.traffic.at>this.trafficAt){
      const {at,ms,rows}=s.traffic
      if(traffic&&s.network&&ms>0&&ms<=15000&&at-ms>=this.trafficAt){
        const rate=bytes()
        for(const r of rows){
          const sum=this.sums.get(r.source)??bytes()
          for(const k of ['rx','tx'] as const){sum[k]+=Math.round(r[k]*ms/1000);rate[k]+=r[k]}
          this.sums.set(r.source,sum)
        }
        this.top={rx:Math.max(this.top?.rx??0,rate.rx),tx:Math.max(this.top?.tx??0,rate.tx)}
      }
      this.trafficAt=at
    }
    const growth=this.last!==s.counters&&difference(s.counters,this.last).length>0
    this.last=s.counters
    return {active:active||growth,speed:tenth(all.output)}
  }
  gap(){this.discard({counters:this.last})}
  build(s:Sample,wall:number,correction:number,ticket:Ticket,service:Service,sections:Sections,username:string,deviceId:string,run:string){
    const {all,get,groups,generating}=measure(s,wall)
    const use=(key:keyof Sections)=>sections[key]&&service.sections[key]
    const models=new Map<string,ReturnType<typeof model>>()
    function entry(raw:string|undefined,provider?:string,normalized=false){
      const id=normalized&&raw==='local'?'local':modelId(raw,provider)
      if(!models.has(id))models.set(id,model(id))
      return models.get(id)!
    }
    for(const {source,model:id,total} of difference(s.counters,this.base)){
      for(const g of [get(source),all])for(const k of fields)g.delta[k]+=total[k]
      if(use('models'))add(entry(id,undefined,true),total,[sourceName(source)])
    }
    if(use('models'))for(const a of generating)add(entry(a.model,a.provider),zero(),[sourceName(a.source)],1)
    const list=[...models.values()].sort((a,b)=>b.output-a.output||(a.id<b.id?-1:1))
    const max=service.limits.maxModels
    if(max>0&&list.length>max){
      const other=model('other')
      for(const m of list.splice(max-1))add(other,m,m.sources,m.generating)
      list.push(other)
    }
    const network=use('traffic')&&s.network,ok=network&&!s.error
    function traffic(id?:SourceId){
      const sum=bytes(),rate=bytes()
      for(const [source,v] of sums)if(!id||id===source){sum.rx+=v.rx;sum.tx+=v.tx}
      for(const r of s.traffic?.rows??[])if(!id||id===r.source){rate.rx+=r.rx;rate.tx+=r.tx}
      return {rxBytes:sum.rx,txBytes:sum.tx,rxBytesPerSecond:s.traffic?Math.round(rate.rx):null,txBytesPerSecond:s.traffic?Math.round(rate.tx):null}
    }
    const sums=this.sums,net=traffic()
    const sources=sourceIds.flatMap(id=>{
      const g=groups.get(id)??group(),live=rates(g),data=ok?traffic(id):undefined
      if(!(live.outputTokS||live.totalTokS||g.agents.tools||g.agents.generating||fields.some(k=>g.delta[k])||
        data&&Object.values(data).some(Boolean)))return []
      return [{source:sourceName(id),agents:g.agents,live,delta:g.delta,traffic:data}]
    })
    const body={
      schema:1,client:identity.client,deviceId,username,run:{id:run,seq:ticket.seq},sentAt:new Date(wall+correction).toISOString(),
      windowMs:ticket.windowMs,activity:ticket.activity,live:{...rates(all),agents:all.agents},
      peak:{outputTokS:tenth(Math.max(this.peak.outputTokS,all.output)),totalTokS:tenth(Math.max(this.peak.totalTokS,all.total))},
      delta:all.delta,title:{metric:'output',redline,level:this.level,heat:share(Math.min(1,(all.output/redline)**.6))},
      traffic:!network?undefined:!ok?{status:'unavailable'}:{status:'ok',includesTools:false,...net,
        peakRxBytesPerSecond:this.top?Math.max(net.rxBytesPerSecond??0,Math.round(this.top.rx)):null,
        peakTxBytesPerSecond:this.top?Math.max(net.txBytesPerSecond??0,Math.round(this.top.tx)):null},
      sources:use('sources')?sources:undefined,models:use('models')&&max?list:undefined,
    }
    const cap=Math.min(16384,service.limits.maxBodyBytes)
    for(const k of ['models','sources'] as const)if(Buffer.byteLength(JSON.stringify(body))>cap)body[k]=undefined
    return JSON.stringify(body)
  }
}
