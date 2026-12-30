import type { MetricPhase } from './types'

// Request intervals are (at - ms, at]. Only the worker reads the transcripts.
// The UI can advance the same window without rescanning files or polling providers.
export const windowMs=3000
export const referenceMs=10*60*1000
export const chartSeconds=40
export type SpeedSample={at:number;ms:number;out:number;inp?:number}
export type SpeedTrace={
  source?:import('./metric-sources').SourceId
  samples:SpeedSample[] // oldest first
  phase?:MetricPhase
  start?:number
  lastEvent?:number
  inferred?:boolean
}

export function duration(start:number|undefined,end:number){
  if(!start||end<start||end-start>15*60000)return 0
  return Math.max(500,end-start)
}

export function windowRate(trace:SpeedTrace,now:number){
  const {rate,estimatedRate}=windowSpeed(trace,now)
  return {rate,estimated:estimatedRate>0}
}

export function windowSpeed(trace:SpeedTrace,now:number,total=false){
  const left=now-windowMs
  let measured=0,estimated=0,tokens=0,elapsed=0,used=0
  const {samples,start,lastEvent}=trace
  const generating=start!=null&&start<=now&&now-(lastEvent??start)<300000
  for(let i=samples.length-1;i>=0;i--){
    const {at,ms}=samples[i]
    const out=samples[i].out+(total?samples[i].inp??0:0)
    if(at<=left&&(!generating||used===3||at<now-referenceMs))break
    if(ms<=0)continue
    const overlap=Math.min(at,now)-Math.max(left,at-ms)
    if(overlap>0){
      const value=out*overlap/ms
      if(trace.inferred)estimated+=value
      else measured+=value
    }
    if(generating&&ms>=1000&&used<3&&at<=start&&at>=now-referenceMs){
      tokens+=out
      elapsed+=ms
      used++
    }
  }
  if(generating&&elapsed){
    // Never extrapolate into a finished response or into a tool/approval gap.
    const since=Math.max(left,start,samples.at(-1)?.at??0)
    if(now>since)estimated+=tokens*(now-since)/elapsed
  }
  return {rate:(measured+estimated)*1000/windowMs,estimatedRate:estimated*1000/windowMs}
}

// Recompute recent points when an actual usage record replaces an in-flight estimate.
export function speedChart(traces:SpeedTrace[],now:number){
  const trend:number[]=[]
  const dayStart=new Date(now).setHours(0,0,0,0)
  let peak=0
  for(let i=chartSeconds-1;i>=0;i--){
    const at=now-1000*i
    let sum=0
    for(const trace of traces)sum+=windowRate(trace,at).rate
    trend.push(Math.round(sum))
    // Only completed request intervals can raise the measured peak.
    let measured=0
    for(const trace of traces)if(!trace.inferred)measured+=windowRate({samples:trace.samples},at).rate
    if(at>=dayStart)peak=Math.max(peak,Math.round(measured))
  }
  return {trend,peak}
}
