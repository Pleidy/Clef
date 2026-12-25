import table from './report-models.json'
const ids=new Map<string,string>()
for(const {id,aliases} of table.models)for(const key of [id,...aliases??[]])ids.set(key.toLowerCase(),id)
const n=table.normalize
function strip(key:string,suffixes:string[],min=0){
  for(;;){
    const end=suffixes.find(s=>key.endsWith(s)&&key.length-s.length>min)
    if(!end)return key
    key=key.slice(0,-end.length)
  }
}
// METRICS 9.2: every intermediate key has priority over further rewrites.
function* candidates(raw:string){
  let key=raw.replace(/\[[^\]]*]/g,'').trim().replace(/\s+/g,' ').toLowerCase()
  yield key
  if(key.startsWith('custom:')){
    key=key.slice(7).replace(/-\d+$/,'').replace(/^[ -]+|[ -]+$/g,'')
    yield key
  }
  key=key.slice(key.lastIndexOf('/')+1)
  yield key
  const [region,vendor]=key.split('.')
  if(n.bedrockRegions.includes(region)&&n.bedrockVendors.includes(vendor))key=key.slice(region.length+1)
  if(n.bedrockVendors.some(v=>key.startsWith(v+'.')))key=key.slice(key.indexOf('.')+1).replace(/-v\d+(?::\d+)?$/,'')
  key=key.replace(/@(\d{8})$/,'-$1').replace(/@[^@]*$/,'')
  yield key
  if(n.freeSuffixes.some(s=>key.endsWith(s)))return
  key=strip(key,n.variantSuffixes)
  yield key
  const rewrite=n.rewrites.find(r=>key.startsWith(r.prefix))
  if(rewrite)yield key=rewrite.to+key.slice(rewrite.prefix.length)
  const fast=[...n.fastSuffixes,'-ultrafast'].find(s=>key.endsWith(s))
  if(fast)yield key=key.slice(0,-fast.length)
  if(n.dateSuffixPrefixes.some(p=>key.startsWith(p)))yield key=key.replace(/-\d{8}$/,'')
  const rule=n.modifierSuffixes.find(r=>key.startsWith(r.prefix))
  if(rule)yield key=strip(key,rule.suffixes,rule.prefix.length)
  if(n.dotHyphenPrefixes.some(p=>key.startsWith(p)))yield key=key.replaceAll('.','-')
}
export function modelId(model:unknown,provider?:unknown){
  const raw=typeof model==='string'?model:''
  if(typeof provider==='string'&&n.freeProviders.includes(provider.trim().toLowerCase())&&
    !n.cloudSuffixes.some(s=>raw.toLowerCase().endsWith(s)))return 'local'
  if(raw&&raw.length<=1024)for(const key of candidates(raw)){
    const id=ids.get(key)
    if(id)return id
    if(table.unknown.some(r=>r.match==='exact'?key===r.value:key.startsWith(r.value)))break
  }
  return 'unknown'
}
