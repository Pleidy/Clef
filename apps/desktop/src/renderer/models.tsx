import { Heading, Foot, useExpansion } from './setting-row'
import { canLeaveProfile } from './profile-guard'
import { chooseEffort } from '@clef/client-runtime'
import { useEffect, useRef, useState } from 'react'
import { CHAT_APPROVAL_MODES, DEFAULT_CHAT_APPROVAL, type AdminResult } from '@clef/contracts'
import {
  AccessChoice, ModelChoice, Choice, Button, Input, displayModel, Ellipsis, ChevronDown,
  RefreshCw, Box, SquareTerminal, Terminal, Globe,
} from '@clef/desktop-ui'
import type { Model, ModelEdit, TaskGroup, TaskModel } from '../ports'
import { admin, exitHint, OperationError, useTask } from './actions'
import { t } from './language'

export const names = { codex: 'Codex', claude: 'Claude Code', agy: 'Antigravity', gemini: 'Gemini CLI', opencode: 'OpenCode', pi: 'pi', dsh: 'dsh' }

const icons = new Map<string, React.ReactNode>([
  ['claude', '✳'], ['gemini', <span>✦</span>], ['opencode', <Box size={19}/>],
  ['agy', <Globe size={19}/>], ['pi', 'π'], ['dsh', <Terminal size={19}/>],
])
export function ProviderIcon({ id }: { id: string }) {
  return <span className="pref-icon" data-driver={id} aria-hidden="true">{icons.get(id) ?? <SquareTerminal size={19}/>}</span>
}

export type List = Extract<AdminResult, { kind: 'list' }>
export type Save = (edit: ModelEdit) => Promise<void>
const text = (data: FormData, key: string) => String(data.get(key) ?? '').trim()

function effortLabel(id:string) {
  const labels:Record<string,string> = { low:t('低','Low'), medium:t('中','Medium'), high:t('高','High'), xhigh:t('极高','Extra high'), max:t('最高','Max') }
  return labels[id] ?? id
}

type ProfileData = {routeId:string; profiles:Model[]; save:Save; groups?:TaskGroup[]}
function primary(profiles:Model[],groups?:TaskGroup[]):Model {
  return profiles.find(p=>p.id==='default') ?? { id:'default', alias:t('默认','Default'), model:groups?.[0]?.models[0], serviceId:groups?.[0]?.serviceId }
}
function groupChoices(groups?:TaskGroup[]) {
  return groups?.flatMap(g=>g.models.map(m=>({id:JSON.stringify([g.serviceId,m]), label:displayModel(m), group:g.name})))
}
export function DefaultModel({routeId,profiles,groups,save,runnable}:ProfileData & {runnable:boolean}) {
  const {row} = useExpansion()
  const current = primary(profiles,groups)
  const [catalog,set] = useState<Extract<AdminResult,{kind:'catalog'}>>()
  const {run,busy,message} = useTask()
  function load(check=false) {
    return run(async()=>{
      set(undefined)
      const result=await window.clef.providerAdmin(check?{kind:'check',routeId,model:current.model}:{kind:'catalog',routeId})
      if(result.kind==='error')return exitHint(result.code)??(result.code==='timeout'?t('连接超时，未能读取模型目录。','The model catalog request timed out.'):
        t('未能读取模型目录 · ','Could not load models · ')+result.code)
      if(result.kind!=='catalog')return
      if ((result.httpStatus??200)>=300) return 'HTTP '+result.httpStatus
      if (!result.models.length) return t('执行端未返回模型。','No models returned.')
      set(result)
    })
  }
  useEffect(()=>{if(!groups && !current.model && runnable) void load()},[runnable,routeId])
  const model = current.model ?? catalog?.defaultModel
  return <div className="default-model" onClick={e=>{
    if(!groups&&!catalog&&!busy&&(e.target as Element).closest('.cf-choice'))void load()
  }}>
    <Choice label={t('默认模型','Default model')} reason={model&&displayModel(model)} search value={groups?JSON.stringify([current.serviceId,model]):model??''}
      choices={groupChoices(groups)??catalog?.models.map(m=>({id:m.id,label:displayModel(m.id)}))??[]}
      change={value=>run(async()=>{
        const [serviceId,id]:[string|undefined,string]=groups?JSON.parse(value):[undefined,value]
        if(id===model && serviceId===current.serviceId)return
        if(row===routeId && document.querySelector('.profile-edit form[data-default=true][data-dirty=true]') && !await canLeaveProfile())return
        const source=groups?.find(g=>g.serviceId===serviceId)
        const result=source?await window.clef.providerAdmin({kind:'catalog',routeId:source.routeId}):catalog
        const models=result?.kind==='catalog'?result.models:undefined
        const found:TaskModel|undefined=models?.find(m=>m.id===id)
        const effort=chooseEffort(found?.efforts??(current.effort?[current.effort]:[]),current.effort,found?.recommendedEffort)
        await save({kind:'model',routeId,id:'default',value:{...current,serviceId,model:id,effort}})
      })}
      footer={<>{message&&<p className="choice-note">{message}</p>}
        {!groups&&<button type="button" className="model-refresh" disabled={busy} onClick={()=>load(true)}>
          <RefreshCw size={15}/>{busy?t('检测中…','Checking…'):message?t('重试','Retry'):t('重新检测','Refresh')}</button>}</>}>
      <span>{model?displayModel(model):'—'}</span><ChevronDown size={13}/>
    </Choice>
  </div>
}

export function Profiles({ routeId, providerName, profiles, save, groups, tryProfile }: ProfileData & {
  providerName:string; tryProfile(text:string):void
}) {
  const original = primary(profiles,groups)
  const custom = profiles.filter(p=>p.id!=='default')
  const [edit, setEdit] = useState<Model>()
  const [service,selectService] = useState<string>()
  const [alias,rename] = useState('')
  const [rules,enable] = useState(false)
  const [instructions,write] = useState('')
  const choices = groupChoices(groups)
  function phrase(p:Model){return '派发'+providerName+' 子会话 '+(p.id==='default'?'':p.alias+' ')+'完成处理'}
  const [catalog, setCatalog] = useState<Omit<Extract<AdminResult, { kind: 'catalog' }>, 'models'> & { models: TaskModel[] }>()
  const [dirty, mark] = useState(false)
  const { run, busy, message } = useTask()
  const [model, setModel] = useState('')
  const [permission, setPermission] = useState<NonNullable<Model['permissionMode']>>(DEFAULT_CHAT_APPROVAL)
  const [effort, setEffort] = useState('')
  const [hint, setHint] = useState('')
  const [loading, setLoading] = useState(false)
  const [remove, setRemove] = useState<Model>()
  const generation = useRef(0)
  const source = groups?.find(g => g.serviceId === service)?.routeId ?? routeId
  const editing = !!edit
  async function refresh(check = true) {
    const rev = ++generation.current
    setLoading(true)
    setHint('')
    try {
      const result = await admin(check ? { kind: 'check', routeId: source, model: model || undefined } : { kind: 'catalog', routeId: source }, 'catalog')
      if ((result.httpStatus ?? 200) >= 300 || !result.models.length) throw new Error('catalog-unavailable')
      if (generation.current === rev) { setCatalog(result); setHint('') }
    } catch (error) {
      if (generation.current === rev) setHint(error instanceof OperationError ? error.message : t('未能读取模型目录，请检查执行端后重试。','Could not load models. Check the provider and retry.'))
    } finally {
      if (generation.current === rev) setLoading(false)
    }
  }
  useEffect(() => {
    setCatalog(previous => previous?.routeId === source ? previous : undefined)
    if (editing) void refresh(false)
    else setLoading(false)
    return () => { generation.current++ }
  }, [routeId, source, editing])
  function editModel(profile?: Model) {
    setEffort(profile?.effort ?? '')
    setHint('')
    setEdit(profile)
    setModel(profile?.model ?? groups?.[0]?.models[0] ?? '')
    selectService(profile?.serviceId ?? groups?.[0]?.serviceId)
    rename(profile?.alias??'')
    enable(!!profile?.guardrails?.enabled)
    write(profile?.guardrails?.text??'')

    setPermission(profile?.permissionMode ?? DEFAULT_CHAT_APPROVAL)
    mark(false)
  }
  useEffect(()=>{
    if(edit?.id==='default')editModel(original)
  },[original.model,original.serviceId])
  const found = catalog?.routeId === source ? catalog.models.find(m => m.id === (model || catalog.defaultModel)) : undefined
  const levels = found?.efforts ?? (effort ? [effort] : [])
  const selectedEffort = chooseEffort(levels, effort, found?.recommendedEffort)
  async function change(profile?:Model) {
    if (!dirty || await canLeaveProfile()) editModel(profile?.id===edit?.id ? undefined : profile)
  }
  return <div data-field="profiles">
    <Heading title={t('配置','Profiles')} add={t('新增配置','Add profile')} onAdd={()=>change({id:'',alias:''})}/>
    <div className="setting-grid">
      {[original,...custom].map(p=>{
        const src=groups?.find(g=>g.serviceId===p.serviceId)?.name
        const access = p.permissionMode==='full-access'?t('完全访问','Full access'):p.permissionMode==='ask'?t('请求批准','Ask'):
          p.permissionMode==='assisted'?t('帮我批准','Auto-review'):p.permissionMode==='read-only'?t('只读','Read only'):p.permissionMode
        const detail=[p.model?displayModel(p.model):t('默认模型','Default model'),p.effort&&t('思考强度'+effortLabel(p.effort),effortLabel(p.effort)+' effort'),access].filter(Boolean).join(' · ')
        return <div key={p.id} className="setting-card profile-tile" data-active={edit?.id===p.id}>
          <div className="pref-row">
            <button className="pref-row stretch" aria-expanded={edit?.id===p.id} onClick={()=>change(p)}>
              <b className="clip">{p.id==='default'&&p.alias==='默认'?t('默认','Default'):p.alias}</b><small className="clip">{src}</small>
            </button>
            <button className="quiet" onClick={()=>tryProfile(phrase(p))}>{t('试用','Try')}</button>
            <Choice label={t('更多','More')} value="" choices={[{id:'edit',label:t('编辑','Edit')},...p.id==='default'?[]:[{id:'delete',label:t('删除','Delete')}]]}
              change={async action=>{
                if(action==='edit') await change(p)
                else if(edit?.id!==p.id||!dirty||await canLeaveProfile())setRemove(p)
              }}><Ellipsis size={16}/></Choice>
          </div>
          <small className="clip" title={detail}>{detail}</small>
        </div>
      })}
    </div>
    {remove && <dialog className="chat-confirm" ref={node => { if (node && !node.open) node.showModal() }} onCancel={e => { e.stopPropagation(); setRemove(undefined) }}>
      <h3>{t('删除模型配置','Delete profile')} · {remove.alias}?</h3>
      <Button onClick={() => setRemove(undefined)}>{t('取消','Cancel')}</Button>
      <Button disabled={busy} onClick={() => void run(async () => {
        await save({ kind: 'model', id: remove.id, routeId })
        if (edit?.id === remove.id) editModel(undefined)
        setRemove(undefined)
      })}>{t('删除','Delete')}</Button>
    </dialog>}
    <output>{message}</output>
    {edit && <section className="setting-card profile-edit">
        <form key={JSON.stringify([edit.id,edit.serviceId,edit.model])} data-default={edit.id==='default'} data-dirty={dirty} onChange={e => { if (!(e.target as Element).closest('.choice-search')) mark(true) }} onSubmit={event => {
          event.preventDefault()
          const data = new FormData(event.currentTarget)
          const id = edit.id || crypto.randomUUID(), alias = text(data, 'alias')
          void run(async () => {
            const keys = [id,alias].map(k => k.replaceAll(/\s/g,'').toLowerCase())
            if (!alias || /[「」]/.test(alias) || (id !== 'default' && keys.includes('default')) ||
              profiles.some(p=>p.id!==edit.id && [p.id,p.alias].some(k=>keys.includes(k.replaceAll(/\s/g,'').toLowerCase()))))
              return t('请使用有效且不重复的别名。', 'Choose a valid, unique alias.')
            await save({ kind: 'model', routeId, id, value: { id, alias, serviceId:service, model: model.trim() || undefined,
              effort: selectedEffort, guardrails: { enabled: data.has('guardrails'), text: instructions },
              fast: data.has('fast'), permissionMode: permission || undefined } })
            editModel(undefined)
          })
        }}>
          <div className="profile-fields">
            <div>
              <span className="pref-label">{t('别名', 'Alias')}</span>
              <Input name="alias" aria-label={t('别名', 'Alias')} required placeholder="编排" value={alias} onChange={e=>rename(e.target.value)}/>
            </div>
            <div><span className="pref-label">{t('模型', 'Model')}</span>
              {choices ? <Choice label={t('模型','Model')} search choices={choices} value={JSON.stringify([service,model])}
                change={v=>{const [id,m]=JSON.parse(v);selectService(id);setModel(m);mark(true)}}/> : <ModelChoice values={catalog?.models.map(m => m.id) ?? []} value={model} custom change={next => {
                mark(true)
                setModel(next)
              }}/>}
            </div>
            {!!levels.length && <div><span className="pref-label">{t('思考强度','Reasoning effort')}</span>
              <Choice label={t('思考强度','Reasoning effort')} choices={levels.map(id=>({id,label:effortLabel(id)}))} value={selectedEffort??''} change={value => { mark(true); setEffort(value) }}/>
            </div>}
            <div><span className="pref-label">{t('权限','Permissions')}</span>
              <AccessChoice values={[...CHAT_APPROVAL_MODES]}
                value={permission} change={value => { mark(true); setPermission(value) }}><ChevronDown size={13}/></AccessChoice>
            </div>
            <label className="pref-row profile-fast">{t('快速模式', 'Fast mode')}<input className="switch" type="checkbox" name="fast" defaultChecked={edit.fast}/></label>
            <label>{t('行为约束','Instructions')}<input className="switch" name="guardrails" type="checkbox" checked={rules} onChange={e=>enable(e.target.checked)}/>
              <small className="clip">{t('启动执行端时附加','Attach on launch')}</small></label>
          </div>
          {catalog && (catalog.authorized!==true||catalog.source==='builtin') && <small title={catalog.source}>{catalog.authorized===null?t('模型目录授权未知','Authorization unknown'):
            catalog.authorized?t('模型目录已授权','Authorized'):t('模型目录未授权','Unauthorized')} · {catalog.models.length}{t(' 个模型',' models')}
            {catalog.source==='builtin'&&t(' · 内置，未经执行端确认',' · Built-in, unverified')}
            {catalog.acpProvidesModels===false&&t(' · 当前版本不提供 ACP 目录',' · No ACP catalog')}</small>}
          {model && catalog && !found && <p>{t('当前 ID 不在目录中，已保留。可重新检测。','Unknown model ID retained. Refresh to check.')}</p>}
          {loading && <p role="status">{t('正在读取模型目录…','Refreshing models…')}</p>}
          {hint && <p role="status">{hint} <button type="button" className="pref-link" onClick={() => void refresh()}>{t('重试','Retry')}</button></p>}
          <textarea hidden={!rules} className="chat-rules-text" aria-label={t('行为约束内容','Instructions')} name="rules" rows={3} value={instructions} onChange={e=>write(e.target.value)}/>
          <Foot note={edit.id==='default'?t('未指定配置时使用此项。','Used when no profile is specified.'):undefined}>
            <Button onClick={()=>change()}>{t('取消','Cancel')}</Button>
            <Button type="submit" tone="primary" disabled={busy}>{t('保存配置','Save profile')}</Button>
          </Foot>
        </form>
      </section>}
  </div>
}
