import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { monitor } from './metrics'
import { defaults } from './source-defaults'
import { systemMemory } from './tray-metrics'

vi.mock('electron',()=>({dialog:{},shell:{}}))
vi.mock('node:os',async original=>({...await original<typeof import('node:os')>(),cpus:vi.fn(()=>[])}))
vi.mock('./tray-metrics',()=>({systemMemory:vi.fn(()=>42)}))

it('keeps quota expiry and midnight totals live without sampling and skips unchanged five-second updates',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(),'clef-metrics-'))
  const settings={...defaults(dir.path),all:false,cpu:false,memory:false,running:true}
  writeFileSync(join(dir.path,'local-metrics.json'),JSON.stringify({settings}))
  const now=new Date(2026,5,1,23,59,10).getTime()
  const link={item:async()=>[],query:async()=>({kind:'usage',turns:[{updatedAt:now,output:42}],
    quotas:[{routeId:'codex',window:'weekly',usedPercent:20,resetsAt:now+20000,updatedAt:now,stale:false}]})}
  const changed=vi.fn()
  let popup=false
  vi.useFakeTimers()
  vi.setSystemTime(now)
  const metrics=monitor(dir.path,dir.path,dir.path,link as never,new Map(),()=>popup,changed)
  try{
    await vi.advanceTimersByTimeAsync(600)
    const s=await metrics.command({action:'read'})
    expect(s.today.output).toBe(42)
    expect(s.quotas[0].stale).toBe(false)
    changed.mockClear()
    vi.advanceTimersByTime(29400)
    expect(s.quotas[0].stale).toBe(true)
    expect(JSON.parse(readFileSync(join(dir.path,'quota-windows.json'),'utf8'))).toEqual([])
    vi.advanceTimersByTime(30000)
    expect(s.today.output).toBe(0)
    expect(changed).toHaveBeenCalledTimes(2)
    expect(cpus).not.toHaveBeenCalled()
    expect(systemMemory).not.toHaveBeenCalled()
    popup=true
    await metrics.command({action:'read'})
    expect(s.memory).toBe(42)
    popup=false
    await metrics.command({action:'toggle',key:'cpu',value:true})
    changed.mockClear()
    vi.advanceTimersByTime(5000)
    expect(cpus).toHaveBeenCalledTimes(2)
    expect(changed).not.toHaveBeenCalled()
    vi.mocked(systemMemory).mockReturnValueOnce(99)
    vi.advanceTimersByTime(5000)
    expect(changed).toHaveBeenCalledWith(s,true)
  }finally{
    await metrics.stop()
    vi.useRealTimers()
  }
})
