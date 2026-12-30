// Paths are relative to the current user's home. No machine- or account-specific IDs.
export const CRITICAL_PERCENT = 95
export const critical = (value:number|null) => value!=null && value>=CRITICAL_PERCENT

export const metricSources = {
  codex:     ['Codex', true, '.codex/sessions'],
  claude:    ['Claude Code', true, '.claude/projects'],
  desktop:   ['Claude Desktop', true, '.claude/projects'],
  dsh:       ['DSH', false, '.dsh/sessions'],
  opencode:  ['OpenCode', false, '.local/share/opencode'],
  gemini:    ['Gemini CLI', false, '.gemini/tmp', '.cache/.gemini/tmp'],
  omp:       ['omp', false, '.omp/agent/sessions'],
  agy:       ['Antigravity', true, '.gemini/antigravity-cli', '.gemini/antigravity'],
  workbuddy: ['WorkBuddy', false, '.workbuddy'],
  buddyai:   ['WorkBuddy AI', false, '.workbuddy-ai'],
  zcode:     ['ZCode', true, '.zcode/cli/db'],
  kimi:      ['Kimi Code CLI', true, '.kimi-code/sessions'],
  grok:      ['Grok Build', true, '.grok/sessions'],
  pi:        ['Pi', true, '.pi/agent/sessions'],
  openclaw:  ['OpenClaw', true, '.openclaw'],
  hermes:    ['Hermes Agent', true, '.hermes'],
  factory:   ['Factory Droid', true, '.factory/sessions'],
  devin:     ['Devin', true, '.local/share/devin/cli'],
  qoder:     ['Qoder IDE', true, 'Library/Application Support/Qoder/SharedClientCache/cache/db',
    'Library/Application Support/QoderCN/SharedClientCache/cache/db'],
  qodercli:  ['Qoder CLI', true, '.qoder/projects', '.qoder-cn/projects'],
  codebuddy: ['CodeBuddy Code', true, '.codebuddy/projects'],
  openbit:   ['OpenBitFun', true, 'Library/Application Support/openbitfun/data/token_usage/records', '.openbitfun'],
  command:   ['Command Code', true, '.commandcode/projects'],
} as const
export type SourceId=keyof typeof metricSources
export const sourceIds=Object.keys(metricSources) as SourceId[]

// Diameter in logical pixels, excluding the transparent shadow margin.
export const gaugeDiameter = {min:64, max:200, standard:144} as const

// Round once in tenths so the displayed used and remaining percentages always add up to 100.
export function quotaPercent(used:number,part:'used'|'remaining'){
  const tenths=Math.min(1000,Math.max(0,Math.round(used*10)))
  return (part==='used'?tenths:1000-tenths)/10
}

// Unfinished external turns can be silent during a tool call or a prompt.
type ActivityView=Pick<import('./types').MetricSnapshot,'running'|'agents'>
export function runningCount(s:ActivityView){
  return s.running+s.agents.filter(a=>!a.provider&&(a.phase||a.rate>0)).length
}
export function meterPhase(s:ActivityView){
  if(s.agents.some(a=>a.phase==='waiting'))return 'waiting'
  if(s.agents.some(a=>a.phase==='tool'))return 'tool'
  return runningCount(s)?'generating':'idle'
}
export function phaseLabel(phase:ReturnType<typeof meterPhase>,english:boolean){
  if(phase==='waiting')return english?'Awaiting input':'等待确认'
  if(phase==='tool')return english?'Using tools':'执行工具'
  if(phase==='generating')return english?'Generating':'生成中'
  return english?'Idle':'待机'
}
export function trafficRates(rows:{rx:number;tx:number}[]){
  let rx=0,tx=0
  for(const row of rows){rx+=row.rx;tx+=row.tx}
  const speed=(n:number)=>n>=1048576?(n/1048576).toFixed(1)+' MB/s':
    n>=1024?(n/1024).toFixed(1)+' KB/s':Math.round(n)+' B/s'
  return [speed(rx),speed(tx)] as const
}

export type QuotaId={routeId:string;family:string;window:string}
export const quotaKey=(q:QuotaId)=>JSON.stringify([q.routeId,q.family,q.window])
export function pinnedWindow(key:string):string|undefined{
  if(!key)return
  try{
    const parts=JSON.parse(key)
    if(Array.isArray(parts)&&typeof parts[2]==='string')return parts[2]
  }catch{ /* Unknown pin format. Keep the quota column visible. */ }
}
export const quotaName=(q:QuotaId)=>q.routeId==='agy'?'Antigravity · '+q.family:
  q.family==='codex'?'Codex':q.family==='claude'?'Claude Code':q.family
export function pinnedQuota<T extends QuotaId & {stale:boolean;usedPercent:number|null}>(windows:T[],pin:string){
  if(pin)return windows.find(q=>quotaKey(q)===pin)
  const available=windows.filter(q=>!q.stale&&q.usedPercent!==null)
  return available.find(q=>q.routeId==='codex'&&q.window==='weekly')??
    available.find(q=>q.window==='weekly')??available[0]
}
