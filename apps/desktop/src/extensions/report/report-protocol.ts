import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { z } from 'zod'
import { productVersion } from '../../resources'
import { defaultRules, limits, type Problem, type Service } from './types'
import type { Outcome } from './report-schedule'

export const identity={
  agent:'Clef/'+productVersion+' (macOS)',
  client:{app:'AgentSpeed',version:productVersion,via:'Clef',platform:'macOS',osMajor:parseInt(process.getSystemVersion?.()??'1',10)},
}
const clamp=(value:number,min:number,max:number)=>Math.min(max,Math.max(min,value))
const number=(fallback:number,min:number,max:number)=>z.int().default(fallback).transform(v=>clamp(v,min,max))
const text=(n:number)=>z.string().transform(s=>Array.from(s.replace(/[\p{Cc}\p{Cf}]/gu,'').trim()).slice(0,n).join(''))
const https=z.string().max(2048).refine(s=>{
  if(!/^https:\/\/[^\s/?#@\\]+(?:\/[^\s\\]*)?$/.test(s)||!URL.canParse(s))return false
  const u=new URL(s)
  return !u.username&&!u.password
})
function address(s:string){
  if(s.length>2048||!/^https?:\/\/[^/?#@\\\s]+(?:\/[^?#\\\s]*)?$/.test(s))throw Error('address')
  const u=new URL(s)
  if(u.protocol==='http:'&&!/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/.test(s))throw Error('address')
  return u
}
const document=z.object({
  protocol:z.literal('agent-speed-report'),versions:z.array(z.int()).refine(a=>a.includes(1)),
  api:z.string(),apiKey:z.object({mode:z.enum(['none','optional']).optional()}).optional(),
  service:z.object({name:text(40).refine(Boolean),description:text(200).optional(),terms:https,privacy:https,
    leaderboard:https.optional().catch(undefined),retentionDays:z.int().transform(n=>clamp(n,0,3650)).optional()}),
  username:z.object({minLength:number(2,1,12),maxLength:number(32,12,32),charset:z.enum(['ascii','unicode']).default('unicode'),
    spaces:z.boolean().default(true)}).optional(),
  limits:z.object({intervalSeconds:number(5,5,300),heartbeatSeconds:number(60,30,900),maxAgeSeconds:number(30,10,120),
    maxBodyBytes:number(16384,4096,65536),maxModels:number(16,0,16)}).optional(),
  sections:z.array(z.string()).default(['sources','models','traffic']),
})
export function parseDiscovery(origin:string,body:unknown):Service{
  const d=document.parse(body),api=address(d.api),config={...limits,...d.limits}
  if(api.protocol==='http:'&&address(origin).protocol!=='http:')throw Error('address')
  config.heartbeatSeconds=Math.max(config.heartbeatSeconds,config.intervalSeconds)
  return {...d.service,origin,api:api.href.replace(/\/$/,''),limits:config,username:d.username??defaultRules,
    sections:{sources:d.sections.includes('sources'),models:d.sections.includes('models')&&config.maxModels>0,traffic:d.sections.includes('traffic')}}
}
async function request(url:string,method:string,signal:AbortSignal,body?:string,headers?:Record<string,string>){
  const response=await fetch(url,{method,body,headers:{'User-Agent':identity.agent,Accept:'application/json',...headers},
    credentials:'omit',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(8000)])})
  const chunks:Uint8Array[]=[]
  let size=0
  if(response.body)for await(const chunk of response.body){
    if((size+=chunk.byteLength)>65536)throw new UnsupportedService()
    chunks.push(chunk)
  }
  let data:unknown
  try{data=JSON.parse(Buffer.concat(chunks).toString())}catch{ /* Empty responses are valid for some operations. */ }
  return {data,status:response.status,retry:response.headers.get('retry-after')}
}
export class UnsupportedService extends Error {}
export async function discover(url:string,signal:AbortSignal){
  const u=address(url.trim())
  if(u.pathname!=='/'&&u.pathname!=='/.well-known/agent-speed-report')throw Error('address')
  const r=await request(u.origin+'/.well-known/agent-speed-report','GET',signal)
  if(r.status!==200)throw Error('offline')
  try{return parseDiscovery(u.origin,r.data)}catch{throw new UnsupportedService()}
}
export function canonical(method:string,url:string,timestamp:string,nonce:string,id:string,body:string){
  const u=new URL(url)
  return ['AGENTSPEED-V1',method,u.host,u.pathname+u.search,timestamp,nonce,id,createHash('sha256').update(body).digest('hex')].join('\n')
}
export function generate(){
  return generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey.export({type:'pkcs8',format:'pem'}).toString()
}
export function credentials(deviceId:string,pem:string){
  const key=createPrivateKey(pem),pub=createPublicKey(key)
  const fingerprint=createHash('sha256').update(pub.export({type:'spki',format:'der'})).digest('hex').slice(0,8).toUpperCase()
  return {deviceId,key,fingerprint,publicKey:pub.export({format:'jwk'})}
}
export type Credentials=ReturnType<typeof credentials>
export type Reply={outcome:Outcome;rank?:number;problem?:Problem;action?:'run'|'register'|'strike'|'clock';serverTime?:number}
const reply=z.object({intervalSeconds:z.int().optional().catch(undefined),rank:z.int().min(1).max(1e8).optional().catch(undefined),
  error:z.object({code:z.string().optional(),serverTime:z.int().optional(),retryAfterSeconds:z.int().nonnegative().optional()}).optional()})
export function classify(status:number,data:unknown,retry:string|null,now:number):Reply{
  const r=reply.safeParse(data).data,e=r?.error
  if(status>=200&&status<300)return {outcome:{kind:'ok',interval:r?.intervalSeconds},rank:r?.rank}
  const sec=retry&&/^\d+$/.test(retry)?Number(retry):retry&&Number.isFinite(Date.parse(retry))?
    Math.ceil((Date.parse(retry)-now)/1000):e?.retryAfterSeconds
  if(status===429||status===503&&sec!=null||e?.code==='rate_limited')return {outcome:{kind:'limit',seconds:clamp(sec??60,5,3600)}}
  if(status<400||status>=500)return {outcome:{kind:'fail'}}
  const outcome={kind:'lost'} as const
  switch(e?.code??({403:'forbidden',410:'gone'} as Record<number,string>)[status]){
    case 'nonce_replayed':return {outcome:{kind:'again'}}
    case 'timestamp_out_of_window':return {outcome,action:'clock',serverTime:e?.serverTime}
    case 'signature_invalid':case 'unknown_device':return {outcome,action:'register'}
    case 'seq_conflict':return {outcome,action:'run'}
    case 'username_taken':return {outcome,problem:'taken'}
    case 'username_invalid':case 'username_mismatch':return {outcome,problem:'invalid'}
    case 'gone':return {outcome,problem:'gone'}
    case 'forbidden':return {outcome,problem:'forbidden'}
    case 'device_conflict':return {outcome,problem:'conflict'}
    case 'version_unsupported':return {outcome,problem:'version'}
    default:return {outcome,action:'strike'}
  }
}
export async function signed(service:Service,c:Credentials,op:'register'|'report'|'rename'|'delete',value:string,now:number,signal:AbortSignal):Promise<Reply>{
  const method=op==='rename'?'PATCH':op==='delete'?'DELETE':'POST'
  const url=service.api+'/v1/'+(op==='report'?'reports':op==='register'?'devices':'devices/'+c.deviceId)
  const body=op==='register'?JSON.stringify({schema:1,deviceId:c.deviceId,publicKey:c.publicKey,client:identity.client,username:value}):
    op==='rename'?JSON.stringify({username:value}):op==='delete'?'':value
  const timestamp=String(Math.floor(now/1000)),nonce=randomBytes(16).toString('base64url')
  const message=canonical(method,url,timestamp,nonce,c.deviceId,body)
  const signature=sign('sha256',Buffer.from(message),{key:c.key,dsaEncoding:'ieee-p1363'}).toString('base64url')
  try{
    const r=await request(url,method,signal,body||undefined,{
      ...(body?{'Content-Type':'application/json'}:{}),'X-AgentSpeed-Device':c.deviceId,'X-AgentSpeed-Timestamp':timestamp,
      'X-AgentSpeed-Nonce':nonce,'X-AgentSpeed-Signature':signature,
    })
    return classify(r.status,r.data,r.retry,now)
  }catch{return {outcome:{kind:'fail'}}}
}
