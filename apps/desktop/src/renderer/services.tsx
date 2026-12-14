import { useState } from 'react'
import { ArrowLeft, Box, Button, ChevronRight, Globe, Input, Plus, RefreshCw, Search, Tag, X } from '@clef/desktop-ui'
import type { ApiProtocol, Driver } from '@clef/contracts'
import type { Endpoint, ModelEdit, ModelSettings } from '../ports'
import { useTask } from './actions'
import { names, type Save } from './models'
import { t } from './language'
import { canLeaveProfile } from './profile-guard'

type Service = ModelSettings['services'][number]
type Runner = Extract<ModelEdit,{kind:'runner'}>
const protocols = { 'openai-responses':'OpenAI Responses', 'openai-chat':'OpenAI Chat', anthropic:'Anthropic Messages' }
const templates = [
  ['OpenCode Go','https://opencode.ai/zen/go/v1','openai-responses'],
  ['DeepSeek','https://api.deepseek.com/v1','openai-chat'],
  ['MiniMax','https://api.minimax.io/v1','openai-chat'],
] as const
const match = (a:string,b:string) => a.trim().toLowerCase() === b.trim().toLowerCase()
function empty():Service {
  return { id:'svc-'+crypto.randomUUID(), name:'', baseUrl:'', protocol:'openai-responses', models:[], hasKey:false }
}
export function Services({ data, save, back }: { data:ModelSettings; save:Save; back?():void }) {
  const [form,set] = useState<Service|undefined>(() => back ? empty() : undefined)
  const [secret,key] = useState('')
  const [manual,enter] = useState('')
  const [dirty,mark] = useState(false)
  const [tested,test] = useState(false)
  const { run,busy,message,setMessage } = useTask()
  const previous = data.services.find(s => s.id === form?.id)
  function show(value?:Service) {
    set(value); key(''); enter(''); mark(false); test(false); setMessage('')
  }
  if (!form) return <>
    <div className="pref-title"><h1>{t('模型服务','Model services')}</h1>
      <Button tone="primary" onClick={() => show(empty())}><Plus size={15}/>{t('添加服务','Add service')}</Button></div>
    <div className="svc-grid columns"><span>{t('服务名称 / API 地址','Name / API URL')}</span><span>{t('模型目录','Models')}</span>
      <span>{t('绑定的执行端','Providers')}</span><span>{t('密钥','Key')}</span></div>
    {data.services.map(s => <button key={s.id} className="svc-grid" onClick={() => show(s)}>
      <span><b><Globe size={16}/>{s.name}</b><small className="clip">{s.baseUrl}</small></span>
      <span>{s.models.length}</span><span className="clip">{data.endpoints.filter(p => p.bindings?.some(b => b.serviceId === s.id)).map(p => p.name).join('、') || '—'}</span>
      <small>{s.hasKey ? t('已保存','Saved') : t('未设置','Not set')}</small><ChevronRight size={15}/></button>)}
    <p className="svc-help">{t('在这里填写服务地址和 API Key。在执行端绑定服务时，勾选需要的模型。','Add a URL and API key here. Select models when binding the service to a provider.')}</p>
  </>
  const f = form
  function change(patch:Partial<Service>) { set({...f,...patch});mark(true);setMessage('');test(false) }
  function cancel(){ if(canLeaveProfile()){show();back?.()} }
  const value = {...f, name:f.name.trim(),baseUrl:f.baseUrl.trim().replace(/\/+$/,'')}
  const changed = previous?.hasKey && previous.baseUrl.replace(/\/+$/,'') !== value.baseUrl && !secret
  const inUse = new Set(data.endpoints.flatMap(p => p.bindings?.filter(b => b.serviceId === f.id).flatMap(b => b.models) ?? []))
  return <form className="svc-form" data-dirty={dirty} autoComplete="off" onSubmit={event => {
    event.preventDefault()
    void run(async () => {
      if (!value.name || !value.baseUrl) return t('请填写名称和地址。','Enter the name and URL.')
      if (changed) return t('服务地址已改变，请重新输入密钥。','Enter a new key for the changed URL.')
      if (data.services.some(s => s.id !== f.id && match(s.name,f.name))) return t('服务名称已使用。','Service name already in use.')
      if (!value.models.length) return t('请先检测目录或手动添加模型。','Detect or add a model first.')
      await save({kind:'service',value,key:secret||undefined}); show();back?.()
    })
  }}>
    <div className="pref-title"><Button tone="plain" aria-label={t('返回','Back')} onClick={cancel}><ArrowLeft size={17}/></Button>
      <h1>{previous?t('编辑模型服务','Edit service'):t('添加模型服务','Add service')}</h1></div>
    {!previous && <div className="svc-templates">{templates.map(([name,baseUrl,protocol]) =>
      <Button key={name} aria-pressed={f.baseUrl===baseUrl} onClick={() => {key('');change({name:name.replace(' ','').toLowerCase(),baseUrl,protocol,models:[]})}}>{name}</Button>)}
      <Button onClick={() => {key('');change({...empty(),id:f.id})}}>{t('自定义','Custom')}</Button></div>}
    <div className="svc-field">{t('服务名称','Service name')}<Input aria-label={t('服务名称','Service name')} required value={f.name} placeholder="opencodego" onChange={e => change({name:e.target.value})}/></div>
    <div className="svc-field">{t('API 地址','API URL')}<Input aria-label={t('API 地址','API URL')} type="url" required value={f.baseUrl} placeholder="https://…" onChange={e => change({baseUrl:e.target.value})}/></div>
    <div className="svc-field">API Key<Input type="password" aria-label="API Key" autoComplete="new-password" value={secret}
      placeholder={previous?.hasKey?t('已保存，留空沿用','Saved in Keychain') : t('保存到系统钥匙串','Save to Keychain')}
      onChange={e => {key(e.target.value);mark(true);test(false)}}/></div>
    <label className="svc-field">{t('接口协议','Protocol')}<select value={f.protocol} onChange={e => change({protocol:e.target.value as ApiProtocol,credentialType:undefined})}>
      {Object.entries(protocols).map(([id,name]) => <option key={id} value={id}>{name}</option>)}</select></label>
    {f.protocol==='anthropic' && <label className="svc-field">{t('认证方式','Authentication')}<select value={f.credentialType??'api-key'} onChange={e=>change({credentialType:e.target.value as Service['credentialType']})}><option value="api-key">API Key</option><option value="bearer">Bearer</option></select></label>}
    <div className="pref-head"><h2>{t('模型目录','Model catalog')}</h2><Tag>{f.models.length}</Tag><span className="stretch"/>
      {tested && <small>{t('已读取目录','Catalog loaded')}</small>}
      <Button disabled={busy||!f.baseUrl} onClick={() => run(async () => {
        if (changed) return t('地址已改变，请重新输入密钥。','Enter a key for the new URL.')
        try {
          const ids = await window.clef.testModels(value,secret||undefined)
          if(!ids.length) return t('未返回模型，可手动添加。','No models returned. Add one manually.')
          change({models:[...new Set([...ids,...f.models])]});test(true)
        } catch {return t('无法读取目录，请检查地址、密钥或手动添加模型。','Check the URL and key, or enter a model manually.')}
      })}><RefreshCw size={14}/>{t('测试连接','Test connection')}</Button></div>
    <div className="pref-row"><Input placeholder={t('输入模型 ID','Model ID')} value={manual} onChange={e=>enter(e.target.value)}
      onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();e.currentTarget.closest('.pref-row')?.querySelector('button')?.click()}}}/>
      <Button disabled={!manual.trim()||f.models.includes(manual.trim())} onClick={()=>{change({models:[manual.trim(),...f.models]});enter('')}}><Plus size={14}/>{t('手动添加','Add model')}</Button></div>
    {f.models.map(id=><div className="svc-line" key={id}><Box size={15}/><span className="clip stretch">{id}</span>
      {inUse.has(id)?<small>{t('已绑定','In use')}</small>:<Button aria-label={t('移除 ','Remove ')+id} tone="plain" onClick={()=>change({models:f.models.filter(m=>m!==id)})}><X size={14}/></Button>}</div>)}
    <div className="pref-row profile-actions"><output className="stretch">{message}</output>
      <Button onClick={cancel}>{t('取消','Cancel')}</Button><Button type="submit" tone="primary" disabled={busy}>{t('保存服务','Save service')}</Button></div>
  </form>
}

function supports(tool:Runner['tool'],protocol:ApiProtocol) {
  return tool==='codex'?protocol==='openai-responses':tool==='claude'?protocol==='anthropic':tool!=='agy'
}
export function Bindings({ endpoint, data, save, close, profiles }: {
  endpoint?:Endpoint; data:ModelSettings; save:Save; close():void; profiles():void
}) {
  const [name,rename] = useState(endpoint?.name??'')
  const [tool,choose] = useState<Runner['tool']>(endpoint?.runMode==='direct'?'direct':endpoint?.driver??endpoint?.defaultDriver??
    (endpoint?.protocol==='anthropic'?'claude':endpoint?.protocol==='openai-chat'?'opencode':'codex'))
  const [bindings,set] = useState<Runner['bindings']>(endpoint?.bindings??[])
  const [focus,view] = useState<string>()
  const [checked,check] = useState<string[]>([])
  const [query,search] = useState('')
  const [only,filter] = useState(false)
  const [adding,add] = useState(false)
  const [dirty,mark] = useState(false)
  const {run,busy,message,setMessage} = useTask()
  const presets = data.profiles[endpoint?.id??'']??[]
  const selected = data.services.find(s=>s.id===focus)
  const current = bindings.find(b=>b.serviceId===focus)
  const used = (id:string) => presets.filter(p=>p.serviceId===focus && p.model===id)
  const missing = presets.find(p=>p.serviceId===focus && p.model && !checked.includes(p.model))
  function show(s?:Service) {
    view(s?.id);check(bindings.find(b=>b.serviceId===s?.id)?.models??[]);search('');filter(false);setMessage('')
    document.querySelector('.pref-scroll')?.scrollTo(0,0)
  }
  function update(next:Runner['bindings']){set(next);mark(true);setMessage('')}
  if (adding) return <Services data={data} save={save} back={()=>add(false)}/>
  if (selected) {
    const models=selected.models.filter(m=>(!only||checked.includes(m))&&m.toLowerCase().includes(query.trim().toLowerCase()))
    return <form className="svc-scope" data-dirty={dirty||JSON.stringify(checked)!==JSON.stringify(current?.models??[])} onSubmit={e=>{
      e.preventDefault()
      if (!checked.length||missing) return
      const item = {serviceId:selected.id,models:checked}
      update(current?bindings.map(b=>b===current?item:b):[...bindings,item]);show()
    }}>
      <div className="pref-title"><Button tone="plain" onClick={()=>show()}><ArrowLeft size={17}/></Button><h1>{t('选择可用模型','Choose models')}</h1><span className="stretch"/><Tag>{name||names[tool as Driver]||'API'}</Tag></div>
      <div className="svc-summary"><Globe size={22}/><div className="stretch"><b>{selected.name}</b><small>{t('只影响当前执行端，其他执行端的选择不变。','Applies only to this provider.')}</small></div>
        <span>{t('已选','Selected')} <b>{checked.length}</b> / {selected.models.length}</span></div>
      <div className="svc-search"><Input leading={<Search size={15}/>} type="search" placeholder={t('搜索模型名称或 ID','Search models')} value={query} onChange={e=>search(e.target.value)}/>
        <div><button type="button" aria-pressed={!only} onClick={()=>filter(false)}>{t('全部','All')}</button><button type="button" aria-pressed={only} onClick={()=>filter(true)}>{t('已选 ','Selected ')}{checked.length}</button></div></div>
      {missing && <div className="svc-warning">{t('请先更换快捷配置使用的模型。','Change the model in this profile first.')}「{missing.alias}」 · {missing.model}
        <Button onClick={()=>check([...new Set([...checked,...(current?.models.filter(m=>used(m).length)??[])])])}>{t('恢复勾选','Restore')}</Button></div>}
      <div className="svc-items">{models.map(m=><label className="svc-line" key={m}>
        <input type="checkbox" checked={checked.includes(m)} onChange={e=>check(e.target.checked?[...checked,m]:checked.filter(x=>x!==m))}/>
        <span className="clip">{m}</span>{used(m).map(p=><Tag key={p.id}>{p.alias}</Tag>)}</label>)}
        {!models.length&&<p className="svc-help">{t('没有匹配的模型。','No matching models.')}</p>}</div>
      <div className="pref-row profile-actions"><small className="stretch">{checked.length?t('已选 ','Selected ')+checked.length:t('请至少选择一个模型','Select one or more models')}</small>
        <Button onClick={()=>show()}>{t('取消','Cancel')}</Button><Button tone="primary" type="submit" disabled={!!missing||!checked.length}>{t('确定选择','Confirm selection')}</Button></div>
    </form>
  }
  const primary = presets.find(p=>p.id==='default')
  const id = endpoint?.id ?? (/^[\w.-]+$/.test(name.trim()) ? name.trim() : '')
  return <form className="svc-form" data-dirty={dirty} onSubmit={e=>{
    e.preventDefault()
    void run(async()=>{
      if (!name.trim()||!bindings.length) return t('请填写执行端名称并选择可用模型。','Enter a provider name and select models.')
      if (data.endpoints.some(p=>p!==endpoint && [p.id,p.name].some(s=>match(s,name))) || Object.keys(names).some(s=>match(s,name))) return t('此名称已使用。','Name already in use.')
      await save({kind:'runner',id:id||'runner-'+crypto.randomUUID().slice(0,8),name:name.trim(),tool,bindings,enabled:endpoint?.enabled!==false})
      close()
    })
  }}>
    <div className="svc-field">{t('执行端名称','Provider name')}<Input aria-label={t('执行端名称','Provider name')} required placeholder="ocgo" value={name} onChange={e=>{rename(e.target.value);mark(true)}}/></div>
    <label className="svc-field">{t('执行工具','Driver')}<select value={tool} onChange={e=>{
      const next=e.target.value as Runner['tool']
      if (bindings.some(b=>!supports(next,data.services.find(s=>s.id===b.serviceId)!.protocol))) return setMessage(t('已有服务和该工具不兼容，请先调整绑定。','Check existing bindings first.'))
      choose(next);mark(true);setMessage('')
    }}>{Object.entries(names).filter(([id])=>id!=='agy').map(([id,n])=><option value={id} key={id}>{id==='codex'?'Codex CLI':n}</option>)}
      <option value="direct">{t('直接 API','Direct API')}</option></select></label>
    <div className="pref-head"><h2>{t('绑定模型服务','Bind services')}</h2><Tag>{bindings.length}</Tag><span className="stretch"/>
      <Button tone="plain" onClick={()=>add(true)}><Plus size={14}/>{t('添加服务','Add service')}</Button></div>
    {data.services.map(s=>{
      const b=bindings.find(b=>b.serviceId===s.id)
      const ok=supports(tool,s.protocol)
      return <div className="svc-bind" key={s.id}>
        <label><input type="checkbox" checked={!!b} disabled={!ok||!s.models.length} onChange={()=>{
          if (!b) return show(s)
          const inUse=presets.find(p=>p.model && p.serviceId===s.id)
          if (inUse) return setMessage(t('请先更换此配置的模型 ','Change the model of ')+inUse.alias)
          update(bindings.filter(x=>x!==b))
        }}/><Globe size={19}/><span><b>{s.name}</b><small>{protocols[s.protocol]}</small></span></label>
        {!ok?<Tag tone="amber">{t('当前协议不兼容','Incompatible protocol')}</Tag>:
          <><small>{b?t('已选 ','Selected ')+b.models.length+' / ':''}{s.models.length}</small>
          <Button tone="plain" disabled={!s.models.length} onClick={()=>show(s)}>{t('选择模型','Select models')}<ChevronRight size={14}/></Button></>}
      </div>
    })}
    {!data.services.length&&<p className="svc-help">{t('先添加一个模型服务，再选择要使用的模型。','Add a model service to get started.')}</p>}
    {endpoint&&<div className="svc-summary inset"><div className="stretch"><b>{t('默认配置','Default profile')}</b><small>{primary?.model||endpoint.defaultModel||'—'}</small></div><Button tone="plain" onClick={profiles}>{t('编辑默认配置','Edit default')}</Button></div>}
    <div className="pref-row profile-actions"><output className="stretch">{message||bindings.length+t(' 个服务 · ',' services · ')+bindings.flatMap(b=>b.models).length+t(' 个可选模型',' models')}</output>
      <Button onClick={()=>{if(canLeaveProfile())close()}}>{t('取消','Cancel')}</Button><Button type="submit" disabled={busy||!bindings.length} tone="primary">{endpoint?t('保存更改','Save changes'):t('创建执行端','Create provider')}</Button></div>
  </form>
}

