import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { PhoneQuota, type UsageReport } from '@clef/contracts'

type Sample = Pick<UsageReport['quotas'][number],'routeId'|'family'|'window'|'usedPercent'|'resetsAt'|'updatedAt'>

// Match the model first, then its known shared pool. Never borrow a different model's quota.
export function selectQuota(rows:Sample[], routeId:string, model:string|undefined, now:number,driver?:string):PhoneQuota {
  const selected=model?.trim().toLowerCase()
  const pool=routeId==='agy' && selected ?
    /gemini/.test(selected)?'gemini':/claude|gpt/.test(selected)?'claude/gpt':undefined : undefined
  const result:PhoneQuota=[]
  for(const window of ['5h','weekly','pool'] as const){
    const candidates=rows.filter(q=>q.routeId===routeId && q.window===window)
    // Codex and Claude can report an account-wide window under a custom service binding.
    const match=[selected,pool,routeId.toLowerCase(),driver==='codex'||driver==='claude'?driver:undefined].find(name=>name && candidates.some(q=>q.family.toLowerCase()===name))
    if(!match)continue
    const q=candidates.filter(row=>row.family.toLowerCase()===match).sort((a,b)=>b.updatedAt-a.updatedAt)[0]
    const used=q.usedPercent
    const validUntil=Math.min(q.updatedAt+86400000,q.resetsAt??Infinity)
    if(used==null || !Number.isFinite(used) || used<0 || used>100 || q.updatedAt>now+60000 || validUntil<=now)continue
    result.push({window,remaining:(1000-Math.round(used*10))/10,resetsAt:q.resetsAt,validUntil})
  }
  return result
}

export async function quotas(directory:string, routeId:string, model?:string, driver?:string):Promise<PhoneQuota>{
  try{
    const file=join(directory,'quota-windows.json')
    if((await stat(file)).size>256*1024)return []
    const rows=JSON.parse(await readFile(file,'utf8'))
    const state=JSON.parse(await readFile(join(directory,'extensions.json'),'utf8'))
    if(!state.enabled.usage)return []
    return PhoneQuota.parse(selectQuota(rows,routeId,model,Date.now(),driver))
  }catch{return []}
}
