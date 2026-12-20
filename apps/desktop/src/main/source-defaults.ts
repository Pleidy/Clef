import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { gaugeSizes, metricSources, sourceIds } from '../metric-sources'
import type { MetricSettings } from '../ports'

export function defaults(home:string):MetricSettings {
  const folders={} as MetricSettings['folders']
  const sources={} as MetricSettings['sources']
  for(const id of sourceIds){
    const [,enabled,...paths]=metricSources[id]
    sources[id]=enabled
    folders[id]=paths.map(p=>join(home,p))
  }
  const t3=join(home,'.t3/userdata/providers/antigravity')
  try{
    for(const d of readdirSync(t3,{withFileTypes:true}))
      if(d.isDirectory()&&existsSync(join(t3,d.name,'antigravity-acp')))folders.agy.push(join(t3,d.name,'antigravity-acp'))
  }catch{ /* optional T3 installation */ }
  return {enabled:true,cpu:true,memory:true,speed:true,weekly:true,running:false,network:false,
    floating:false,animate:true,manual:false,all:true,codexQuota:true,desktopQuota:true,agyQuota:true,
    pin:'',gaugeSize:'medium',sources,folders}
}

export function mergeSettings(home:string,saved?:Partial<MetricSettings>){
  const result=defaults(home)
  if(!saved)return result
  for(const key of Object.keys(result) as (keyof MetricSettings)[]){
    if(key==='folders'||key==='sources'||key==='pin'||key==='gaugeSize')continue
    if(typeof saved[key]==='boolean')result[key]=saved[key]!
  }
  for(const source of sourceIds){
    const paths=saved.folders?.[source]
    if(Array.isArray(paths)&&paths.length&&paths.every(p=>typeof p==='string'&&p.startsWith('/')))
      result.folders[source]=[...new Set(paths)]
    if(typeof saved.sources?.[source]==='boolean')result.sources[source]=saved.sources[source]
  }
  if(typeof saved.pin==='string')result.pin=saved.pin
  if(saved.gaugeSize && gaugeSizes.includes(saved.gaugeSize))result.gaugeSize=saved.gaugeSize
  // The previous format persisted the old off-by-default values even when editing unrelated settings.
  if(!('pin' in saved)){result.memory=true;result.desktopQuota=true}
  return result
}
