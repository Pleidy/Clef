import type { usage } from '../main'
type SourceId=usage.SourceId

export const preset='https://deng.codexradar.com'
export const defaults={sources:true,models:true,traffic:false}
export type Sections=typeof defaults
export const sourceName=(id:SourceId)=>({
  claude:'claudeCode',desktop:'claudeDesktop',dsh:'deepseek',agy:'antigravity',buddyai:'workbuddyAi',
  grok:'grokBuild',factory:'droid',qodercli:'qoderCli',codebuddy:'codebuddyCode',openbit:'openbitfun',command:'commandCode',
} as Partial<Record<SourceId,string>>)[id]??id

export const defaultRules={minLength:2,maxLength:32,charset:'unicode',spaces:true}
export function validateName(name:string,rules=defaultRules){
  if(name.normalize('NFKC')!==name)return 'characters'
  const chars=Array.from(name)
  if(chars.length<rules.minLength||chars.length>rules.maxLength)return 'length'
  let marks=0
  for(const c of chars){
    if(/\s/u.test(c)&&(c!==' '||!rules.spaces))return 'spaces'
    if(!(rules.charset==='ascii'?/^[a-z0-9 _.-]$/i:/^[\p{L}\p{M}\p{N} _.-]$/u).test(c))return 'characters'
    marks=/\p{M}/u.test(c)?marks+1:0
    if(marks>4)return 'characters'
  }
  if(!/^[\p{L}\p{N}]/u.test(name))return 'start'
  if(name.endsWith(' ')||name.includes('  '))return 'spaces'
  return null
}
export function randomName(){
  return 'racer-'+Array.from(crypto.getRandomValues(new Uint8Array(6)),n=>(n%36).toString(36)).join('')
}
export const limits={intervalSeconds:5,heartbeatSeconds:60,maxAgeSeconds:30,maxBodyBytes:16384,maxModels:16}
export type Service={
  origin:string;api:string;name:string;description?:string;terms:string;privacy:string;leaderboard?:string
  retentionDays?:number;username:typeof defaultRules;limits:typeof limits;sections:Sections
}
export type ReportCommand=
  | {op:'read'|'open'|'check'|'disable'|'pause'|'resume'|'forget'|'remove'|'cancel'}
  | {op:'preview';username?:string;sections?:Sections;english?:boolean}
  | {op:'service';url:string}
  | {op:'start';username:string;sections:Sections}
  | {op:'rename';username:string}
  | {op:'sections';sections:Sections}
export type Problem='taken'|'invalid'|'gone'|'forbidden'|'conflict'|'version'|'rejected'|'offline'|'changed'|'key'|'delete'|'unsupported'|'clock'|'storage'
export type ReportState={
  enabled:boolean;hasRun?:boolean;status:'off'|'checking'|'registering'|'active'|'idle'|'paused'|'standby'|'retrying'|'attention'
  service?:Service;confirming?:boolean;username:string;sections:Sections;network:boolean;all:boolean;speed:number;unknown?:boolean
  renameError?:'taken'|'invalid'|'offline'
  delivered?:number;rank?:number;deviceId?:string;fingerprint?:string;problem?:Problem;preview?:string
}
