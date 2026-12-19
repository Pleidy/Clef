// Paths are relative to the current user's home. No machine- or account-specific IDs.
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

// Round once in tenths so the displayed used and remaining percentages always add up to 100.
export function quotaPercent(used:number,part:'used'|'remaining'){
  const tenths=Math.min(1000,Math.max(0,Math.round(used*10)))
  return (part==='used'?tenths:1000-tenths)/10
}

export type QuotaId={routeId:string;family:string;window:string}
export const quotaKey=(q:QuotaId)=>JSON.stringify([q.routeId,q.family,q.window])
export const quotaName=(q:QuotaId)=>q.routeId==='agy'?'Antigravity · '+q.family:
  q.family==='codex'?'Codex':q.family==='claude'?'Claude Code':q.family
export function pinnedQuota<T extends QuotaId & {stale:boolean;usedPercent:number|null}>(windows:T[],pin:string){
  if(pin)return windows.find(q=>quotaKey(q)===pin)
  const available=windows.filter(q=>!q.stale&&q.usedPercent!==null)
  return available.find(q=>q.routeId==='codex'&&q.window==='weekly')??
    available.find(q=>q.window==='weekly')??available[0]
}
