export type MetricSource = import('./metric-sources').SourceId
export type MetricSettings = {
  enabled: boolean; cpu: boolean; memory: boolean; speed: boolean; weekly: boolean; running: boolean
  network: boolean; floating: boolean; animate: boolean; manual: boolean; all: boolean
  gaugeDetail: boolean
  gaugeSize: number
  codexQuota: boolean; desktopQuota: boolean; agyQuota: boolean; pin: string
  sources: Record<MetricSource, boolean>; folders: Record<MetricSource, string[]>
}
export type MetricFlag = Exclude<keyof MetricSettings, 'sources' | 'folders' | 'pin' | 'gaugeSize'>
export type MetricCommand =
  | { action:'read' | 'reload' | 'quota' }
  | { action:'pin'; key:string }
  | { action:'reveal'; source:MetricSource; index:number }
  | { action:'toggle'; key: MetricFlag | MetricSource; value:boolean }
  | { action:'gaugeSize'; size:number; preview?:boolean }
  | { action:'folder'; source:MetricSource; remove?:number; reset?:boolean }
export type MetricTotal = { input:number; output:number; cache:number; reasoning:number; count:number; ms:number; timed:number; cost:number|null }
export type MeterQuota = import('@clef/contracts').UsageReport['quotas'][number]
export type MetricPhase = 'generating'|'tool'|'waiting'
export type NativeStats = {
  daily: Record<string, Record<string, MetricTotal>>
  nativeTiming?:Record<string,{ms:number;timed:number}>
  quotas: MeterQuota[]; finished?: {sid:string; state:'completed'|'failed'|'stopped'}[]
  current: {sid?:string; start?:number; name:string; estimated?:boolean; rate:number; at:number; model?:string; effort?:string; phase?:MetricPhase; until?:number}[]
  paths?:Partial<Record<MetricSource,boolean[]>>; failures?:MetricSource[]
  files: Partial<Record<MetricSource,number>>; busy:boolean; errors:number
}
export type MetricSnapshot = {
  settings:MetricSettings; data:NativeStats; quotas:MeterQuota[]
  today: MetricTotal; total:MetricTotal; history:Record<string,MetricTotal>
  rate:number; estimated?:boolean; peak:number; cpu:number|null; memory:number|null; trend:number[]
  agents:{sid?:string; session?:string; turnId?:string; start?:number; title:string; model?:string; effort?:string; provider:string; rate:number; estimated?:boolean; at:number; phase?:MetricPhase}[]
  traffic:{name:string; rx:number; tx:number}[]; networkError:boolean; networkReady:boolean
  cooldown:number; message:string; running:number; updated:number
}
