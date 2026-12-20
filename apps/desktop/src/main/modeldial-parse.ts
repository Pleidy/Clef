import { z } from 'zod'
import { platforms, minute, type Advice, type Board, type Configuration, type Health, type Observation, type Platform, type Point, type Status } from '../modeldial.ts'

const id=z.string().trim().min(1).max(240).regex(/^[^\p{Cc}\p{Cf}]+$/u)
const date=z.string().transform(s=>Date.parse(s)).pipe(z.number().positive())
const score=z.number().min(0).max(100)
const axis=score.nullish().transform(v=>v??null)
const amount=z.number().nonnegative().nullish().transform(v=>v??null)
const rate=z.number().min(0).max(1).nullish().transform(v=>v==null?null:Math.round((1-v)*1000)/10)
const signal=z.enum(['normal','watch','elevated','insufficient','unknown']).catch('unknown')
const bucket=z.object({
  hourEnd:z.number().optional(), dayStart:z.number().optional(), hasEnoughSamples:z.boolean(),
  rollingRate:rate, rollingBaselineRate:rate, rollingStatus:signal, rate, baselineRate:rate, peakStatus:signal,
})
const product=z.object({
  currentWindow:z.object({status:signal,rate,baselineRate:rate,insufficientReason:z.string().nullish()}),
  hourly24h:z.array(bucket).max(48).optional(),daily30d:z.array(bucket).max(32).optional(),
  trackRecord30d:z.object({episodes:z.array(z.object({
    startHour:z.number(),endHour:z.number().nullish(),peakStatus:signal,peakRate:rate,baselineRate:rate,recoveryStatus:z.string()
  })).max(744)}).nullish()
})
const summary=z.object({
  generatedAtUtc:date,collectionPaused:z.boolean(),
  officialStatus:z.record(z.string(),z.object({
    health:z.enum(['operational','degraded_performance','partial_outage','major_outage','unknown']).catch('unknown'),
    freshness:z.string().catch('unknown')
  })),
  fingerprintSignal:z.object({stale:z.boolean(),updatedAtUtc:date,products:z.record(z.string(),product)})
})
function points(values:z.infer<typeof bucket>[] = [], hourly:boolean):Point[]{
  return values.flatMap(v=>{
    const time=hourly?v.hourEnd:v.dayStart
    if(!time)return []
    const signal:Observation=hourly?v.rollingStatus:v.peakStatus
    const sufficient=v.hasEnoughSamples&&(!hourly||signal!=='insufficient')
    return [{time:time*1000,full:sufficient?(hourly?v.rollingRate:v.rate):null,
      baseline:hourly?v.rollingBaselineRate:v.baselineRate,signal}]
  })
}
export function parseStatus(input:unknown,now=Date.now()):Status{
  const s=summary.parse(input), f=s.fingerprintSignal
  const products=(Object.keys(platforms) as Platform[]).map((id):Health=>{
    const o=s.officialStatus[id], p=f.products[id], w=p?.currentWindow
    const enough=w && w.status!=='insufficient' && w.status!=='unknown' && w.rate!=null
    return {id, official:o?.health??'unknown', stale:o?.freshness!=='fresh',
      signal:enough?w.status:w?.status==='insufficient'?'insufficient':'unknown',
      calibrating:w?.insufficientReason==='calibrating_baseline', full:enough?w.rate:null, baseline:w?.baselineRate??null,
      hours:points(p?.hourly24h,true),days:points(p?.daily30d,false),
      incidents:(p?.trackRecord30d?.episodes??[]).map(e=>({time:e.startHour*1000,end:(e.endHour??0)*1000,
        full:e.peakRate,baseline:e.baselineRate,signal:e.peakStatus,recovered:e.recoveryStatus==='recovered'}))
        .sort((a,b)=>b.time-a.time)}
  })
  return {generated:s.generatedAtUtc,observed:f.updatedAtUtc,paused:s.collectionPaused,
    stale:f.stale||now-f.updatedAtUtc>45*minute,products}
}

const overview=z.object({
  qualityPublication:z.object({policy_id:z.string().startsWith('five-axis-b25-f20-mc25-a15-m15-')}),
  snapshot:z.object({batch_id:id,published_at:date,entries:z.array(z.object({
    candidate_id:id,model_id:id,connection_id:id,reasoning_effort:id,
    five_axis_variant:z.string().nullish(),overall_score:axis,backend_score:axis,frontend_score:axis,
    mainline_closure_score:axis,aesthetic_score:axis,maintainability_score:axis
  })).min(1).max(2000)}),
  displayNames:z.record(z.string(),id),hiddenModelIds:z.array(id).optional(),
  metrics:z.record(z.string(),z.object({overall:z.object({elapsed_ms:amount,estimated_api_cost_usd:amount}).nullish()}))
})
export function parseBoard(input:unknown,html:string):Board{
  const o=overview.parse(input), s=o.snapshot
  const entries:Configuration[]=s.entries.flatMap(e=>{
    if(e.overall_score==null||e.five_axis_variant!=='mainline'||o.hiddenModelIds?.includes(e.model_id))return []
    const m=o.metrics[e.candidate_id]?.overall
    return [{id:e.candidate_id,model:e.model_id,name:o.displayNames[e.model_id]??e.model_id,
      effort:e.reasoning_effort,route:e.connection_id,score:e.overall_score,
      axes:[e.backend_score,e.frontend_score,e.mainline_closure_score,e.aesthetic_score,e.maintainability_score],
      ms:m?.elapsed_ms??null,cost:m?.estimated_api_cost_usd??null}]
  })
  if(!entries.length)throw Error('No five-axis entries')
  // The JSON has no canonical rank. Read only identifiers and rank from matching published rows.
  const ranking:Board['ranking']=[]
  if(html.includes(s.batch_id)){
    for(const match of html.matchAll(/<tr data-model="([^"]{1,240})"[^>]*><td>(\d+)<\/td>([\s\S]{1,3200}?)<span class="effort-label">([^<]{1,40})<\/span>/g)){
      const effort=/[?&]config=[^&"]{1,500}%7[Ee]([a-zA-Z_-]+)&/.exec(match[3])?.[1]??match[4]
      const candidates=entries.filter(e=>e.model===match[1]&&e.effort===effort)
      if(candidates.length===1&&!ranking.some(r=>r.id===candidates[0].id))ranking.push({rank:Number(match[2]),id:candidates[0].id})
    }
  }
  return {batch:s.batch_id,published:s.published_at,entries,ranking}
}
const role=z.object({id,model:id,provider:id,reasoningEffort:id,overallScore:score,backendScore:axis,
  frontendScore:axis,knowledgeScore:axis,elapsedMs:amount,estimatedReferenceCostUsd:amount})
  .transform((v):Configuration=>({id:v.id,model:v.model,name:v.model,route:v.provider,effort:v.reasoningEffort,
    score:v.overallScore,axes:[v.backendScore,v.frontendScore,v.knowledgeScore],ms:v.elapsedMs,cost:v.estimatedReferenceCostUsd}))
const advice=z.object({generatedAt:date,profiles:z.array(z.object({
  id:z.enum(['balanced','quality','value']),mainAgent:role,workerAgent:role,
  selection:z.object({workerAgent:z.object({usedFallback:z.boolean()})})
})).min(1).max(3)})
export function parseAdvice(input:unknown):Advice{
  const a=advice.parse(input)
  return {published:a.generatedAt,profiles:a.profiles.map(p=>({id:p.id,main:p.mainAgent,worker:p.workerAgent,
    fallback:p.selection.workerAgent.usedFallback}))}
}

const time=z.number().nonnegative()
const point=z.object({time,full:score.nullable(),baseline:score.nullable(),signal})
const configuration=z.object({id,model:id,name:id,effort:id,route:id,axes:z.array(score.nullable()).min(3).max(5),
  score,ms:amount,cost:amount})
const savedStatus=z.object({generated:time,observed:time,paused:z.boolean(),stale:z.boolean(),
  products:z.array(z.object({id:z.enum(['codex','claude_code','gemini']),
    official:z.enum(['operational','degraded_performance','partial_outage','major_outage','unknown']),
    stale:z.boolean(),signal,calibrating:z.boolean(),full:score.nullable(),baseline:score.nullable(),
    hours:z.array(point),days:z.array(point),incidents:z.array(point.extend({end:time,recovered:z.boolean()}))
  })).length(3)})
const savedBoard=z.object({batch:id,published:time,entries:z.array(configuration).min(1),
  ranking:z.array(z.object({rank:z.number().positive(),id}))})
const savedAdvice=z.object({published:time,profiles:z.array(z.object({id:z.enum(['balanced','quality','value']),
  main:configuration,worker:configuration,fallback:z.boolean()})).min(1)})
// The local cache can be truncated or belong to an older installation. Reject malformed
// data before it reaches the tray timer, the phone or a renderer.
const feeds=z.enum(['status','board','advice'])
export const cache=z.object({
  version:z.literal(1),
  alarms:z.partialRecord(z.enum(['codex','claude_code','gemini']),z.object({official:z.boolean(),measured:z.boolean()})).catch({}),
  data:z.object({enabled:z.literal(true),alerts:z.boolean(),updated:z.partialRecord(feeds,time),failed:z.partialRecord(feeds,z.boolean()),
    status:savedStatus.optional(),board:savedBoard.optional(),advice:savedAdvice.optional()}),
})
