import { closeSync, constants, fstatSync, openSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { request } from 'node:http'
import { quota } from './metrics-index'
import type { MeterQuota } from '../ports'

export function readCache(path:string,limit=8*1024*1024){
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try{
    const stat=fstatSync(fd)
    if(!stat.isFile()||stat.uid!==process.getuid?.()||stat.size>limit)throw Error('Invalid cache')
    return JSON.parse(readFileSync(fd,'utf8'))
  }finally{closeSync(fd)}
}

type Model={label:string;quotaInfo?:{remainingFraction:number;resetTime?:string}}
export function statusWindows(models:Model[],at:number){
  const groups=new Map<string,MeterQuota>()
  if(!Array.isArray(models))return []
  for(const m of models){
    const family=/gemini/i.test(m?.label)?'Gemini':/claude|gpt/i.test(m?.label)?'Claude/GPT':''
    const left=m?.quotaInfo?.remainingFraction
    if(!family||typeof left!=='number'||!(left>=0&&left<=1))continue
    const used=100-left*100
    if((groups.get(family)?.usedPercent??-1)>=used)continue
    // Local status describes a model pool, and doesn't promise a particular window length.
    groups.set(family,{...quota('agy','pool',used,at,Date.parse(m.quotaInfo?.resetTime??'')||null),
      family,source:'Antigravity'})
  }
  return [...groups.values()]
}

// Worker only. No discovery from user-added paths, no external addresses or redirects.
// Use only the already-running local language server, never start the CLI.
export async function runningServer(home:string):Promise<MeterQuota[]>{
  const dir=join(home,'.gemini/antigravity/daemon')
  for(const file of readdirSync(dir).filter(f=>/^hub_.*\.json$/.test(f)).slice(0,4)){
    try{
      const {pid,httpPort:port,csrfToken}=readCache(join(dir,file),8192)
      if(!Number.isSafeInteger(pid)||pid<=0||!Number.isSafeInteger(port)||port<1024||port>65535||
        typeof csrfToken!=='string'||!csrfToken||csrfToken.length>256)continue
      const opts={encoding:'utf8',timeout:1500,maxBuffer:8192} as const
      const executable=execFileSync('/bin/ps',['-p',String(pid),'-o','comm='],opts).trim()
      if(executable!=='/Applications/Antigravity.app/Contents/Resources/bin/language_server')continue
      const listener=execFileSync('/usr/sbin/lsof',['-nP','-a','-p',String(pid),'-iTCP:'+port,'-sTCP:LISTEN','-Fn'],opts)
      if(!listener.includes('n127.0.0.1:'+port+'\n'))continue
      return await new Promise<MeterQuota[]>((resolve,reject)=>{
        const req=request({hostname:'127.0.0.1',port,method:'POST',agent:false,signal:AbortSignal.timeout(2000),
          path:'/exa.language_server_pb.LanguageServerService/GetUserStatus',
          headers:{'Content-Type':'application/json','Connect-Protocol-Version':'1','X-Codeium-Csrf-Token':csrfToken}},
        res=>{
          res.on('error',reject)
          if(res.statusCode!==200){res.destroy();resolve([]);return}
          const chunks:Buffer[]=[]
          let size=0
          res.on('data',(chunk:Buffer)=>{
            size+=chunk.length
            if(size>2*1024*1024)res.destroy(Error('Response too large'))
            else chunks.push(chunk)
          })
          res.on('end',()=>{
            try{
              const status=JSON.parse(Buffer.concat(chunks).toString('utf8')).userStatus
              resolve(statusWindows(status?.cascadeModelConfigData?.clientModelConfigs,Date.now()))
            }catch{resolve([])}
          })
        })
        req.on('error',reject)
        req.end('{}')
      })
    }catch{ /* stale discovery file */ }
  }
  return []
}
