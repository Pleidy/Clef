import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi, afterEach } from 'vitest'
import { PhoneInsights } from '@clef/contracts'
import { modelDial, transitions } from '../src/main/modeldial'
import { parseBoard, parseStatus } from '../src/main/modeldial-parse'
import { expired, matchScore, minute, platformFor, tierSignal, warning, type DialState } from '../src/modeldial'

const now=Date.now()
const time=new Date(now).toISOString()
const sample=(status='normal',rate:number|null=.12678,health='operational')=>({
  generatedAtUtc:time,collectionPaused:false,officialStatus:{codex:{health,freshness:'fresh'}},
  fingerprintSignal:{stale:false,updatedAtUtc:time,products:{codex:{
    currentWindow:{status,rate,baselineRate:.18,insufficientReason:'calibrating_baseline'},
    hourly24h:[{hourEnd:1200,rollingRate:.08,hasEnoughSamples:false,rollingStatus:'insufficient'}],
  }}}
})
const board={qualityPublication:{policy_id:'five-axis-b25-f20-mc25-a15-m15-test'},
  snapshot:{batch_id:'batch-1',published_at:time,entries:['high','max'].map((effort,i)=>({
    candidate_id:effort,connection_id:'benchmark',model_id:'gpt-abc',reasoning_effort:effort,
    overall_score:81+i,mainline_closure_score:90,knowledge_score:99,five_axis_variant:'mainline',
  }))},displayNames:{'gpt-abc':'GPT ABC'},metrics:{max:{overall:{elapsed_ms:23456,estimated_api_cost_usd:0}}}}
const html='batch-1<tr data-model="gpt-abc"><td>05</td><td><a href="/models/gpt-abc?config=gpt-abc%7Emax&amp;axis=overall"></a><span class="effort-label">high</span></td></tr>'
function state():DialState{
  return {enabled:true,alerts:true,loading:false,failed:{},updated:{status:now},status:parseStatus(sample())}
}
afterEach(()=>vi.useRealTimers())
it('preserves the published rank and exact effort, using delivery instead of the legacy knowledge score',()=>{
  const b=parseBoard(board,html)
  expect(b.ranking).toEqual([{rank:5,id:'max'}])
  expect(matchScore(b,'gpt-abc','high')?.score).toBe(81)
  expect(matchScore(b,'gpt-abc','max')?.axes).toEqual([null,null,90,null,null])
  expect(matchScore(b,'gpt-abc','max')?.cost).toBe(0)
  expect(matchScore(b,'gpt-abc','medium')).toBeUndefined()
  expect(matchScore(b,'gpt-abc-foo','max')).toBeUndefined()
  expect(parseBoard(board,html.replace('batch-1','batch-0')).ranking).toEqual([])
  expect(()=>parseBoard({...board,qualityPublication:{policy_id:'old'}},html)).toThrow()
})
it('rejects ambiguous routes, out-of-bounds rates and missing data',()=>{
  const b=parseBoard(board,html)
  b.entries.push({...b.entries[0],route:'other',id:'other'})
  expect(matchScore(b,'gpt-abc','high')).toBeUndefined()
  expect(()=>parseStatus(sample('normal',1.3))).toThrow()
  expect(parseStatus(sample('normal',null)).products[0].full).toBeNull()
})
it('inverts lower-tier share once and leaves insufficient time buckets and products empty',()=>{
  const s=parseStatus(sample())
  expect(s.products[0]).toMatchObject({full:87.3,baseline:82,signal:'normal'})
  expect(s.products[0].hours[0].full).toBeNull()
  expect(s.products[1].full).toBeNull()
  expect(parseStatus(sample('insufficient',0)).products[0]).toMatchObject({full:null,calibrating:true})
  expect(parseStatus(sample('normal',0)).products[0].full).toBe(100)
})
it('shows a platform measurement independently of benchmark coverage and official outages',()=>{
  const s=state()
  expect(platformFor('claude')).toBe('claude_code')
  expect(platformFor('custom')).toBeUndefined()
  expect(tierSignal(s,'gemini')).toEqual({signal:'unavailable'})
  s.status=parseStatus(sample('normal',.12678,'major_outage'))
  expect(tierSignal(s,'codex')).toEqual({signal:'normal',full:87.3,baseline:82})
  for(const signal of ['watch','elevated']){
    s.status=parseStatus(sample(signal,.4))
    s.status.products[0].baseline=null
    expect(tierSignal(s,'codex')).toEqual({signal,full:60,baseline:null})
  }
})
it('only shows group rates when the current window is fresh and has enough observations',()=>{
  const s=state()
  s.status=parseStatus(sample('insufficient',.2))
  expect(tierSignal(s,'codex')).toEqual({signal:'calibrating'})
  s.status.products[0].calibrating=false
  expect(tierSignal(s,'codex')).toEqual({signal:'insufficient'})
  s.status=parseStatus(sample())
  s.status.observed=now-46*minute
  expect(tierSignal(s,'codex',now)).toEqual({signal:'stale'})
  s.status=parseStatus(sample())
  expect(tierSignal(s,'codex',now+36*minute)).toEqual({signal:'stale'})
  s.status.stale=true
  expect(tierSignal(s,'codex')).toEqual({signal:'stale'})
  s.status.paused=true
  expect(tierSignal(s,'codex')).toEqual({signal:'paused'})
  s.status=parseStatus(sample())
  s.failed.status=true
  expect(tierSignal(s,'codex')).toEqual({signal:'unavailable'})
  delete s.status
  s.failed.status=false
  s.loading=true
  expect(tierSignal(s,'codex')).toEqual({signal:'loading'})
})
it('never announces a recovery on stale, missing or watch signals',()=>{
  const prev={},notify=vi.fn(),s=state()
  for(const kind of ['normal','watch','elevated','elevated','insufficient','watch','normal','normal']){
    s.status=parseStatus(sample(kind))
    transitions(s,prev,notify)
  }
  expect(notify.mock.calls).toEqual([['codex',true],['codex',false]])
  s.status=parseStatus(sample('normal',0,'partial_outage'))
  expect(warning(s)).toBe(true)
  s.failed.status=true
  expect(warning(s)).toBe(false)
  s.failed.status=false
  expect(expired(s,now+36*minute)).toBe(true)
  s.status.paused=true
  expect(warning(s)).toBe(false)
})
it('keeps an official alert separate from sparse measurements',()=>{
  const prev={},notify=vi.fn(),s=state()
  for(const health of ['major_outage','unknown','operational']){
    s.status=parseStatus(sample('insufficient',null,health))
    transitions(s,prev,notify)
  }
  expect(notify.mock.calls).toEqual([['codex',true],['codex',false]])
})
it('uses one read-only snapshot for both screens and strips routes and incidents from the phone',()=>{
  const s=state()
  s.board=parseBoard(board,html)
  const p=PhoneInsights.parse(s)
  expect(Object.keys(p.board!.entries[0])).toEqual(['model','effort','score'])
  expect(p.status!.products[0]).not.toHaveProperty('incidents')
  expect(p).not.toHaveProperty('alerts')
})
it('does no work until enabled, deduplicates callers and isolates failed feeds',async()=>{
  vi.useFakeTimers()
  using temp=mkdtempDisposableSync(join(tmpdir(),'dial-'))
  const dir=temp.path
  const load=vi.fn(async (key:string)=>{
    if(key==='board')throw Error('unexpected')
    return ({overview:JSON.stringify(board),ranking:html,status:JSON.stringify(sample()),advice:'{}'} as Record<string,string>)[key]
  })
  const app=modelDial(dir,()=>{},()=>{},load)
  expect(app.command('read').enabled).toBe(false)
  expect(load).not.toHaveBeenCalled()
  app.command('enable')
  app.command('refresh')
  await vi.advanceTimersByTimeAsync(1000)
  expect(load).toHaveBeenCalledTimes(4)
  expect(app.command('read').failed).toEqual({status:false,board:false,advice:true})
  app.command('refresh')
  expect(load).toHaveBeenCalledTimes(4)
  app.suspend(true)
  await vi.advanceTimersByTimeAsync(16*minute)
  expect(load).toHaveBeenCalledTimes(4)
  app.suspend(false)
  await vi.advanceTimersByTimeAsync(1100)
  expect(load).toHaveBeenCalledTimes(5)
  app.stop()
  const next=modelDial(dir,()=>{},()=>{},load)
  expect(next.command('read').board?.ranking.length).toBe(1)
  next.command('disable')
  expect(readFileSync(join(dir,'modeldial.json'),'utf8')).not.toContain('gpt-abc')
  next.stop()
})
it('does not repopulate disabled data after a late response or a malformed file',async()=>{
  using temp=mkdtempDisposableSync(join(tmpdir(),'dial-'))
  const dir=temp.path
  writeFileSync(join(dir,'modeldial.json'),'{')
  const updated=vi.fn()
  const app=modelDial(dir,updated,()=>{},async()=>JSON.stringify(sample()))
  app.command('enable')
  app.command('disable')
  await new Promise(resolve=>setImmediate(resolve))
  expect(app.command('read').status).toBeUndefined()
  expect(app.command('read').enabled).toBe(false)
  app.stop()
})
