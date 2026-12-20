export const platforms = {codex:'Codex', claude_code:'Claude Code', gemini:'Gemini'}
export type Platform = keyof typeof platforms
export type Observation = 'normal'|'watch'|'elevated'|'insufficient'|'unknown'
export type Official = 'operational'|'degraded_performance'|'partial_outage'|'major_outage'|'unknown'
export interface Point {time:number; full:number|null; baseline:number|null; signal:Observation}
export interface Health {
  id:Platform
  official:Official
  stale:boolean
  signal:Observation
  calibrating:boolean
  full:number|null
  baseline:number|null
  hours:Point[]
  days:Point[]
  incidents:(Point & {end:number; recovered:boolean})[]
}
export interface Status {generated:number; observed:number; paused:boolean; stale:boolean; products:Health[]}
export interface Configuration {
  id:string; model:string; name:string; effort:string; route:string
  axes:(number|null)[]; score:number; ms:number|null; cost:number|null
}
export interface Board {batch:string; published:number; entries:Configuration[]; ranking:{rank:number;id:string}[]}
export interface Profile {id:'balanced'|'quality'|'value'; main:Configuration; worker:Configuration; fallback:boolean}
export interface Advice {published:number; profiles:Profile[]}
export type Feed = 'status'|'board'|'advice'
export type DialCommand = 'read'|'enable'|'disable'|'notify'|'mute'|'refresh'|'benchmarks'|'open'
export type DialState = {
  enabled:boolean; alerts:boolean; status?:Status; board?:Board; advice?:Advice
  updated:Partial<Record<Feed,number>>; failed:Partial<Record<Feed,boolean>>; loading:boolean
}
export const minute = 60000
export function expired(state:DialState, now=Date.now()){
  return !state.enabled || !state.status || state.failed.status || state.status.paused ||
    now-state.status.generated>35*minute || now-(state.updated.status||0)>35*minute
}
export function issue(product:Health, status:Status){
  return (!product.stale && product.official!=='operational' && product.official!=='unknown') ||
    (!status.stale && product.signal==='elevated')
}
export function warning(state:DialState){
  return !expired(state) && !!state.status?.products.some(p=>issue(p,state.status!))
}
export function platformFor(driver?:string):Platform|undefined{
  if(driver==='claude'||driver==='claude_code')return 'claude_code'
  if(driver==='codex'||driver==='gemini')return driver
}
// The crowd signal belongs to the platform, independently of the model's benchmark.
export function tierSignal(state:DialState, id:Platform, now=Date.now()){
  const status=state.status
  if(status?.paused)return {signal:'paused'} as const
  if(state.failed.status)return {signal:'unavailable'} as const
  if(!status)return {signal:state.loading?'loading':'unavailable'} as const
  if(expired(state,now)||status.stale||now-status.observed>45*minute)return {signal:'stale'} as const
  const product=status.products.find(p=>p.id===id)
  if(product?.signal==='insufficient')return {signal:product.calibrating?'calibrating':'insufficient'} as const
  if(!product||product.signal==='unknown'||product.full==null)return {signal:'unavailable'} as const
  return {signal:product.signal, full:product.full, baseline:product.baseline}
}
// Only accept explicit model IDs, never a display-name substring or a nearby effort.
export function matchScore(board:Board|undefined, model?:string, effort?:string){
  if(!board||!model)return
  const exact=board.entries.filter(row=>row.effort===(effort||'default')&&row.model===model)
  if(exact.length)return exact.length===1?exact[0]:undefined
  const aliases=board.entries.filter(row=>row.effort===(effort||'default')&&
    row.model.replace(/^(anthropic|google|openai)\//,'')===model)
  return aliases.length===1?aliases[0]:undefined
}
