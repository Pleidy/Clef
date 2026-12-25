import type { SourceId } from './metric-sources'
import type { SpeedTrace } from './metric-speed'

export type Counter={source:SourceId;model:string;total:{
  requests:number;output:number;input:number;cachedInput:number;cacheWriteInput:number
  reasoning:number;measuredOutput:number;measuredMs:number
}}
export type UsageRow=Pick<Counter['total'],'input'|'output'|'cachedInput'|'cacheWriteInput'|'reasoning'>&{
  at:number;source:SourceId;key:string;model:unknown;provider?:unknown;start?:number;ms:number;partial:boolean
}
export type Agent={source:SourceId;at:number;phase?:string;model?:string;provider?:string}
export type Sample={
  sourceIds:SourceId[];windowSpeed:typeof import('./metric-speed').windowSpeed
  counters:Counter[];traces:SpeedTrace[];agents:Agent[];network:boolean;error?:boolean
  traffic?:{at:number;ms:number;rows:{source:SourceId;rx:number;tx:number}[]}
}
export type Metrics={reporting:(since?:number)=>void;sample:()=>Sample}
export type UsageSource=Metrics & {network():boolean;all():boolean}
export interface UsageLedger {
  since:number
  has(key:string):boolean
  exclude(key:string):void
  record(row:UsageRow,now:number):void
  snapshot():Counter[]
}
