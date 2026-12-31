import { useState } from 'react'
import { Box, Button, Choice, Globe, Input, Plus, RefreshCw, Search, Tag, X } from '@clef/desktop-ui'
import { driverProtocols, supportsProtocol as supports, type ApiProtocol, type Driver } from '@clef/contracts'
import type { Endpoint, ModelEdit, ModelSettings } from '../ports'
import { exitHint, useTask } from './actions'
import { names, type Save } from './models'
import { t } from './language'
import { Cell, Foot, Heading, SettingRow, useExpansion } from './setting-row'
import { canLeaveProfile } from './profile-guard'

function presentPicker(node:HTMLDialogElement|null) {
  node?.showModal()
}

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
export function Services({data,save}:{data:ModelSettings;save:Save}) {
  const {row,show}=useExpansion()
  const add=t('添加服务','Add service')
  const close=()=>show(undefined,true)
  return <>
    <div className="pref-title"><h1>{t('模型服务','Model services')}</h1>
      <button className="pref-link" onClick={()=>show('new-service')}><Plus size={14}/>{add}</button></div>
    <div className="setting-box">
      {!data.services.length&&row!=='new-service'&&<div className="setting-line"><small>
        {t('添加模型服务，供自定义执行端使用。','Add a model service to use with your custom providers.')}
      </small></div>}
      {row==='new-service'&&<SettingRow id={row} title={add} icon={<Globe size={16}/>}>
        <ServiceForm data={data} save={save} close={close}/>
      </SettingRow>}
      {data.services.map(service=><SettingRow key={service.id} id={service.id} icon={<Globe size={16}/>} title={service.name}
        hint={service.baseUrl+' · '+service.models.length+t(' 个模型',' models')+(service.hasKey?'':t(' · 未设置密钥',' · No API key'))}>
        <ServiceForm data={data} save={save} previous={service} close={close}/>
      </SettingRow>)}
    </div>
  </>
}
function ServiceForm({ data, save, previous, close }: { data:ModelSettings; save:Save; previous?:Service; close():void }) {
  const [form,set] = useState<Service>(()=>previous??empty())
  const [secret,key] = useState('')
  const [manual,enter] = useState('')
  const [dirty,mark] = useState(false)
  const [tested,test] = useState(false)
  const { run,busy,message,setMessage } = useTask()
  const f = form
  function change(patch:Partial<Service>) { set({...f,...patch});mark(true);setMessage('');test(false) }
  const owners=data.endpoints.filter(p=>p.bindings?.some(b=>b.serviceId===f.id)).map(p=>p.name)
  const value = {...f, name:f.name.trim(),baseUrl:f.baseUrl.trim().replace(/\/+$/,'')}
  const changed = previous?.hasKey && previous.baseUrl.replace(/\/+$/,'') !== value.baseUrl && !secret
  const inUse = new Set(data.endpoints.flatMap(p => p.bindings?.filter(b => b.serviceId === f.id).flatMap(b => b.models) ?? []))
  return <form className="svc-form" data-dirty={dirty||!!manual} autoComplete="off" onSubmit={event => {
    event.preventDefault()
    void run(async () => {
      if (!value.name || !value.baseUrl) return t('请填写名称和地址。','Enter the name and URL.')
      if (changed) return t('服务地址已改变，请重新输入密钥。','Enter a new key for the changed URL.')
      if (data.services.some(s => s.id !== f.id && match(s.name,f.name))) return t('服务名称已使用。','Service name already in use.')
      if (!value.models.length) return t('请先检测目录或手动添加模型。','Detect or add a model first.')
      await save({kind:'service',value,key:secret||undefined}); close()
    })
  }}>
    {!previous&&<Heading title={t('服务模板','Template')}>
      <Choice label={t('服务模板','Template')} value={templates.find(([,url])=>url===f.baseUrl)?.[0]??'custom'}
        choices={[{id:'custom',label:t('自定义','Custom')},...templates.map(([id])=>({id,label:id}))]}
        change={id=>{
          key('')
          const item=templates.find(([name])=>name===id)
          change({...empty(),id:f.id,...item&&{name:id.replace(' ','').toLowerCase(),baseUrl:item[1],protocol:item[2]}})
        }}/>
    </Heading>}
    <div className="setting-card">
      <div className="setting-cells pair">
        <Cell label={t('服务名称','Service name')}><Input aria-label={t('服务名称','Service name')} required value={f.name} placeholder={t('输入服务名称','Enter service name')} onChange={e=>change({name:e.target.value})}/></Cell>
        <Cell label={t('接口协议','Protocol')}><Choice label={t('接口协议','Protocol')} value={f.protocol}
          choices={Object.entries(protocols).map(([id,label])=>({id,label}))} change={v=>change({protocol:v as ApiProtocol,credentialType:undefined})}/></Cell>
      </div>
      <div className="setting-cells pair">
        <Cell label={t('API 地址','API URL')}><Input aria-label={t('API 地址','API URL')} type="url" required value={f.baseUrl} placeholder="https://api.example.invalid/v1" onChange={e=>change({baseUrl:e.target.value})}/></Cell>
        <Cell label="API Key"><Input type="password" aria-label="API Key" autoComplete="new-password" value={secret}
          placeholder={previous?.hasKey?t('已保存，留空沿用','Leave blank to keep saved key'):t('保存到系统钥匙串','Save to Keychain')}
          onChange={e=>{key(e.target.value);mark(true);test(false)}}/></Cell>
      </div>
      {f.protocol==='anthropic'&&<div className="setting-cells pair"><Cell label={t('认证方式','Authentication')}>
        <Choice label={t('认证方式','Authentication')} value={f.credentialType??'api-key'} change={v=>change({credentialType:v as Service['credentialType']})}
          choices={[{id:'api-key',label:'API Key'},{id:'bearer',label:'Bearer'}]}/>
      </Cell></div>}
    </div>
    <Heading title={t('模型目录 · ','Models · ')+f.models.length}>
      {tested && <small>{t('已读取目录','Catalog loaded')}</small>}
      <button type="button" className="pref-link" disabled={busy||!f.baseUrl} onClick={() => run(async () => {
        if (changed) return t('地址已改变，请重新输入密钥。','Enter a key for the new URL.')
        try {
          const ids = await window.clef.testModels(value,secret||undefined)
          if(!ids.length) return t('未返回模型，可手动添加。','No models returned. Add one manually.')
          change({models:[...new Set([...ids,...f.models])]});test(true)
        } catch (error) {return exitHint((error as Error).message) ?? t('无法读取目录，请检查地址、密钥或手动添加模型。','Check the URL and key, or enter a model manually.')}
      })}><RefreshCw size={14}/>{t('测试连接','Test connection')}</button></Heading>
    <div className="setting-card catalog"><div className="pref-row"><Input placeholder={t('输入模型 ID','Model ID')} value={manual} onChange={e=>enter(e.target.value)}
      onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();e.currentTarget.closest('.pref-row')?.querySelector('button')?.click()}}}/>
      <button type="button" className="quiet" disabled={!manual.trim()||f.models.includes(manual.trim())} onClick={()=>{change({models:[manual.trim(),...f.models]});enter('')}}><Plus size={14}/>{t('手动添加','Add model')}</button></div>
    <div className="catalog-grid">
    {f.models.map(id=><div className="pref-row" key={id}><Box size={15}/><span className="clip stretch">{id}</span>
      {inUse.has(id)?<small>{t('已绑定','In use')}</small>:<button type="button" aria-label={t('移除 ','Remove ')+id} onClick={()=>change({models:f.models.filter(m=>m!==id)})}><X size={14}/></button>}</div>)}
    </div></div>
    <Foot note={message||(owners.length?t('已绑定至','Used by ')+owners.join('、'):'')}>
      {previous && !owners.length && <Button disabled={busy} onClick={()=>run(async()=>{
        if(!window.confirm(t('删除此模型服务及密钥？','Delete this service and its API key?')))return
        await save({kind:'deleteService',id:previous.id})
        close()
      })}>{t('删除服务','Delete service')}</Button>}
      <Button onClick={async ()=>{if(!dirty||await canLeaveProfile())close()}}>{t('取消','Cancel')}</Button><Button type="submit" tone="primary" disabled={busy}>{t('保存服务','Save service')}</Button></Foot>
  </form>
}

export function Bindings({ endpoint, data, save, close, network }: {
  endpoint?:Endpoint; data:ModelSettings; save:Save; close():void; network?(identity:React.ReactNode):React.ReactNode
}) {
  const [editing,edit]=useState(!endpoint)
  const [name,rename] = useState(endpoint?.name??'')
  const initialTool:Runner['tool']=endpoint?.runMode==='direct'?'direct':endpoint?.driver??endpoint?.defaultDriver??
    (endpoint?.protocol==='anthropic'?'claude':endpoint?.protocol==='openai-chat'?'opencode':'codex')
  const [tool,choose]=useState<Runner['tool']>(initialTool)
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
  }
  function update(next:Runner['bindings']){set(next);mark(true);setMessage('')}
  function picker() {
    if(!selected)return
    const models=selected.models.filter(m=>(!only||checked.includes(m))&&m.toLowerCase().includes(query.trim().toLowerCase()))
    return <dialog className="model-picker" ref={presentPicker} onCancel={e=>{e.stopPropagation();show()}}><form className="svc-scope" onSubmit={e=>{
      e.preventDefault()
      if (!checked.length||missing) return
      const item = {serviceId:selected.id,models:checked}
      update(current?bindings.map(b=>b===current?item:b):[...bindings,item]);show()
    }}>
      <div className="pref-title"><h1>{t('选择可用模型','Choose models')}</h1><span className="stretch"/><Tag>{name||names[tool as Driver]||'API'}</Tag></div>
      <div className="svc-summary"><Globe size={22}/><div className="stretch"><b>{selected.name}</b><small>{t('只影响当前执行端，其他执行端的选择不变。','Applies only to this provider.')}</small></div>
        <span>{t('已选','Selected')} <b>{checked.length}</b> / {selected.models.length}</span></div>
      <div className="svc-search"><Input leading={<Search size={15}/>} type="text" placeholder={t('搜索模型名称或 ID','Search models')} value={query} onChange={e=>search(e.target.value)}/>
        <div><button type="button" aria-pressed={!only} onClick={()=>filter(false)}>{t('全部','All')}</button><button type="button" aria-pressed={only} onClick={()=>filter(true)}>{t('已选 ','Selected ')}{checked.length}</button></div></div>
      {missing && <div className="svc-warning">{t('请先更换配置使用的模型。','Change the model in this profile first.')}「{missing.alias}」 · {missing.model}
        <Button onClick={()=>check([...new Set([...checked,...(current?.models.filter(m=>used(m).length)??[])])])}>{t('恢复勾选','Restore')}</Button></div>}
      <div className="svc-items">{models.map(m=><label className="svc-line" key={m}>
        <input type="checkbox" checked={checked.includes(m)} onChange={e=>check(e.target.checked?[...checked,m]:checked.filter(x=>x!==m))}/>
        <span className="clip">{m}</span>{used(m).map(p=><Tag key={p.id}>{p.alias}</Tag>)}</label>)}
        {!models.length&&<p className="svc-help">{t('没有匹配的模型。','No matching models.')}</p>}</div>
      <div className="pref-row profile-actions"><small className="stretch">{checked.length?t('已选 ','Selected ')+checked.length:t('请至少选择一个模型','Select one or more models')}</small>
        <Button onClick={()=>show()}>{t('取消','Cancel')}</Button><Button tone="primary" type="submit" disabled={!!missing||!checked.length}>{t('确定选择','Confirm selection')}</Button></div>
    </form></dialog>
  }
  const id = endpoint?.id ?? (/^[\w.-]+$/.test(name.trim()) ? name.trim() : '')
  return <>
    {picker()}
    <form className="binding-form" data-dirty={dirty} onSubmit={e=>{
    e.preventDefault()
    void run(async()=>{
      if (!name.trim()||!bindings.length) return t('请填写执行端名称并选择可用模型。','Enter a provider name and select models.')
      if (data.endpoints.some(p=>p!==endpoint && [p.id,p.name].some(s=>match(s,name))) || Object.keys(names).some(s=>match(s,name))) return t('此名称已使用。','Name already in use.')
      await save({kind:'runner',id:id||'runner-'+crypto.randomUUID().slice(0,8),name:name.trim(),tool,bindings,enabled:endpoint?.enabled!==false})
      if(endpoint){mark(false);edit(false)}else close()
    })
  }}>
    {editing&&<div className="setting-card setting-cells pair">
      <Cell label={t('执行端名称','Provider name')}><Input aria-label={t('执行端名称','Provider name')} required placeholder="my-relay" value={name} onChange={e=>{rename(e.target.value);mark(true)}}/></Cell>
      <Cell label={t('执行工具','Driver')}><Choice label={t('执行工具','Driver')} value={tool} choices={[
        ...Object.entries(names).filter(([id])=>driverProtocols[id as Driver].length).map(([id,n])=>({id,label:id==='codex'?'Codex CLI':n})),
        {id:'direct',label:t('直接 API','Direct API')},
      ]} change={value=>{
      const next=value as Runner['tool']
      if (bindings.some(b=>!supports(next,data.services.find(s=>s.id===b.serviceId)!.protocol))) return setMessage(t('已有服务和该工具不兼容，请先调整绑定。','Check existing bindings first.'))
      choose(next);mark(true);setMessage('')
      }}/></Cell>
    </div>}
    <Heading title={endpoint?t('模型服务','Model services'):t('绑定模型服务','Bind services')} add={t('添加服务','Add service')} onAdd={()=>add(true)}/>
    <div className="setting-grid">
    {data.services.map(s=>{
      const b=bindings.find(b=>b.serviceId===s.id)
      const ok=supports(tool,s.protocol)
      return <div className="setting-card binding-tile" key={s.id}><div className="pref-row">
        <label><input type="checkbox" checked={!!b} disabled={!ok||!s.models.length} onChange={()=>{
          if (!b) return show(s)
          const inUse=presets.find(p=>p.model && p.serviceId===s.id)
          if (inUse) return setMessage(t('请先更换此配置的模型 ','Change the model of ')+inUse.alias)
          update(bindings.filter(x=>x!==b))
        }}/><b className="clip">{s.name}</b></label>
        {!ok?<Tag tone="amber">{t('当前协议不兼容','Incompatible protocol')}</Tag>:
          <button type="button" className="quiet" disabled={!s.models.length} onClick={()=>show(s)}>{t('选择模型','Select models')}</button>}
        </div><small>{protocols[s.protocol]} · {b?t('已选 ','Selected ')+b.models.length+' / ':''}{s.models.length}{!b&&t(' 个模型',' models')}</small>
      </div>
    })}
    </div>
    {!data.services.length&&<p>{t('先添加一个模型服务，再选择要使用的模型。','Add a model service to get started.')}</p>}
    <output>{message}</output>
    {(editing||dirty)&&<Foot note={bindings.length+t(' 个服务 · ',' services · ')+bindings.flatMap(b=>b.models).length+t(' 个可选模型',' models')}>
      <Button onClick={async ()=>{
        if(dirty&&!await canLeaveProfile())return
        if(!endpoint)return close()
        rename(endpoint.name);choose(initialTool)
        set(endpoint.bindings??[]);edit(false);mark(false);setMessage('')
      }}>{t('取消','Cancel')}</Button>
      <Button type="submit" disabled={busy||!bindings.length} tone="primary">{endpoint?t('保存更改','Save changes'):t('创建执行端','Create provider')}</Button>
    </Foot>}
  </form>
  {adding&&<ServiceForm data={data} save={save} close={()=>add(false)}/>}
  {network?.(<Cell label={t('名称','Name')}><span className="clip">{endpoint?.name}</span>
    <button className="quiet" onClick={()=>edit(true)}>{t('修改','Edit')}</button></Cell>)}
  </>
}
