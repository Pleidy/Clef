import { canLeaveProfile } from './profile-guard'
import { chooseEffort } from '@clef/client-runtime'
import { useEffect, useRef, useState } from 'react'
import { CHAT_APPROVAL_MODES, DEFAULT_CHAT_APPROVAL, type AdminResult } from '@clef/contracts'
import {
  AccessChoice, ModelChoice, EffortChoice, Choice, Button, Input,
  Pencil, Plus, RefreshCw, Tag, Trash2, Box, SquareTerminal, Terminal, Globe,
} from '@clef/desktop-ui'
import type { Model, ModelEdit, TaskGroup, TaskModel } from '../ports'
import { admin, OperationError, useTask } from './actions'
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

export function Profiles({ routeId, providerName, profiles, save, groups, tryProfile, openDefault }: {
  routeId: string; providerName: string; profiles: Model[]; save: Save; groups?: TaskGroup[]; tryProfile(text:string):void; openDefault?:boolean
}) {
  const original = profiles.find(p=>p.id==='default') ?? { id:'default', alias:'默认', model:groups?.[0]?.models[0], serviceId:groups?.[0]?.serviceId }
  const custom = profiles.filter(p=>p.id!=='default')
  const [edit, setEdit] = useState<Model|undefined>(openDefault ? original : undefined)
  const [service,selectService] = useState(edit?.serviceId)
  const [alias,rename] = useState(edit?.alias??'')
  const [rules,enable] = useState(!!edit?.guardrails?.enabled)
  const [instructions,write] = useState(edit?.guardrails?.text??'')
  const choices = groups?.flatMap(g=>g.models.map(m=>({id:JSON.stringify([g.serviceId,m]), label:m, group:g.name})))
  function phrase(p:Model){return '派发'+providerName+' 子会话 '+(p.id==='default'?'':p.alias+' ')+'完成处理'}
  const [catalog, setCatalog] = useState<Omit<Extract<AdminResult, { kind: 'catalog' }>, 'models'> & { models: TaskModel[] }>()
  const [dirty, mark] = useState(false)
  const { run, busy, message } = useTask()
  const [model, setModel] = useState(edit?.model ?? '')
  const [permission, setPermission] = useState(edit?.permissionMode ?? DEFAULT_CHAT_APPROVAL)
  const [effort, setEffort] = useState(edit?.effort ?? '')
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
    document.querySelector('.pref-scroll')?.scrollTo(0,0)
    setPermission(profile?.permissionMode ?? DEFAULT_CHAT_APPROVAL)
    mark(false)
  }
  const found = catalog?.routeId === source ? catalog.models.find(m => m.id === (model || catalog.defaultModel)) : undefined
  const levels = found?.efforts ?? (effort ? [effort] : [])
  const selectedEffort = chooseEffort(levels, effort, found?.recommendedEffort)
  function profileRow(p:Model) {
    const src=groups?.find(g=>g.serviceId===p.serviceId)?.name??t('本机登录','Local')
    const access = p.permissionMode==='full-access'?t('完全访问','Full access'):p.permissionMode==='ask'?t('请求批准','Ask'):
      p.permissionMode==='assisted'?t('帮我批准','Auto-review'):p.permissionMode==='read-only'?t('只读','Read only'):p.permissionMode||t('默认','Default')
    return <div className="quick-entry" key={p.id}>
      <button onClick={()=>editModel(p)}><b className="clip">{p.alias}</b></button>
      <button onClick={()=>editModel(p)}><span className="clip">{p.model||t('默认模型','Default model')}</span><small>{src}</small></button>
      <span>{p.effort || '—'}</span><span>{access}</span>
      <button className="pref-link" onClick={()=>tryProfile(phrase(p))}>{t('试用','Try')}</button>
      <button aria-label={t('编辑', 'Edit')} onClick={() => editModel(p)}><Pencil size={15}/></button>
      {p.id!=='default' && <button aria-label={t('删除', 'Delete')} onClick={() => setRemove(p)}><Trash2 size={15}/></button>}
    </div>
  }
  return <div className="model-profiles" data-list={!edit}>
    {!edit && <div className="saved-profiles">
      <div className="pref-head"><h2>{t('默认配置','Default profile')}</h2><span className="stretch"/>
        {!groups&&<Button disabled={busy} onClick={()=>run(()=>refresh())}><RefreshCw size={14}/>{t('检测模型目录','Check models')}</Button>}
        <Button tone="primary" onClick={()=>editModel({id:'',alias:''})}><Plus size={15}/>{t('新增配置','Add profile')}</Button></div>
      <small>{t('派发子会话时，未指定配置就使用这一项。','Used when no profile is specified.')}</small>
      {profileRow(original)}
      <div className="pref-head"><h2>{t('自定义配置','Custom profiles')}</h2></div>
      {custom.length>0&&<div className="quick-entry columns"><span>{t('别名','Alias')}</span><span>{t('模型 / 来源','Model / source')}</span><span>{t('思考强度','Effort')}</span><span>{t('权限','Access')}</span></div>}
      {custom.map(profileRow)}
      <div className="svc-summary inset"><div className="stretch"><small>{t('派发示例','Example')}</small>{phrase(custom[0]??original)}</div>
        <Button tone="plain" onClick={()=>tryProfile(phrase(custom[0]??original))}>{t('填入会话','Try in chat')}</Button></div>
      {hint&&<p role="status">{hint}</p>}
    </div>}
    {remove && <dialog className="chat-confirm" ref={node => { if (node && !node.open) node.showModal() }} onCancel={() => setRemove(undefined)}>
      <h3>{t('删除模型配置','Delete profile')} · {remove.alias}?</h3>
      <Button onClick={() => setRemove(undefined)}>{t('取消','Cancel')}</Button>
      <Button disabled={busy} onClick={() => void run(async () => {
        await save({ kind: 'model', id: remove.id, routeId })
        if (edit?.id === remove.id) editModel(undefined)
        setRemove(undefined)
      })}>{t('删除','Delete')}</Button>
    </dialog>}
    <div className="pref-head edit-heading" hidden={!edit}>
      {edit && <h2>{edit.id ? t('编辑配置', 'Edit profile') : t('添加配置', 'Add profile')}{edit.id && <Tag tone="accent">{edit.alias}</Tag>}</h2>}
      {edit && catalog && <small title={catalog.source}>
        {catalog.authorized === null ? t('模型目录授权未知', 'Authorization unknown') :
          catalog.authorized ? t('模型目录已授权', 'Authorized') : t('模型目录未授权', 'Unauthorized')} · {catalog.models.length}{t(' 个模型', ' models')}
        {catalog.httpStatus && ' · HTTP ' + catalog.httpStatus}
      </small>}
      {edit && <button className="pref-link" onClick={() => { if (canLeaveProfile()) editModel(undefined) }}>{t('返回配置列表','Back to profiles')}</button>}
    </div>
    {catalog?.source === 'builtin' && <p role="status">
      {catalog.acpProvidesModels === false && t('该版本不通过 ACP 提供模型列表。', 'This version does not list models over ACP. ')}
      {t('内置，未经执行端确认', 'Built-in, unverified')}
    </p>}
    <output>{message}</output>
    {edit && <>
      <section className="cf-card pref-card">
        <form key={edit.id} data-dirty={dirty} onChange={() => mark(true)} onSubmit={event => {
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
          <div className="pref-fields">
            <div>
              <span className="pref-label">{t('别名', 'Alias')}</span>
              <Input name="alias" aria-label={t('别名', 'Alias')} required placeholder="编排" value={alias} onChange={e=>rename(e.target.value)}/>
            </div>
            <div><span className="pref-label">{t('模型', 'Model')}</span>
              {choices ? <Choice label={t('模型','Model')} search choices={choices} value={JSON.stringify([service,model])}
                change={v=>{const [id,m]=JSON.parse(v);selectService(id);setModel(m);setEffort('');mark(true)}}/> : <ModelChoice values={catalog?.models.map(m => m.id) ?? []} value={model} custom change={next => {
                mark(true)
                if (next !== model) setEffort('')
                setModel(next)
              }}/>}
            </div>
            {!!levels.length && <div><span className="pref-label">{t('思考强度','Reasoning effort')}</span>
              <EffortChoice values={levels} value={selectedEffort} change={value => { mark(true); setEffort(value) }}/>
            </div>}
            <div><span className="pref-label">{t('权限','Permissions')}</span>
              <AccessChoice values={[...CHAT_APPROVAL_MODES]}
                value={permission} change={value => { mark(true); setPermission(value) }}/>
            </div>
            <label className="pref-row profile-fast">{t('快速模式', 'Fast mode')}<input className="switch" type="checkbox" name="fast" defaultChecked={edit.fast}/></label>
          </div>
          {model && catalog && !found && <p>{t('当前 ID 不在目录中，已保留。可重新检测。','Unknown model ID retained. Refresh to check.')}</p>}
          {loading && <p role="status">{t('正在读取模型目录…','Refreshing models…')}</p>}
          {hint && <p role="status">{hint} <button type="button" className="pref-link" onClick={() => void refresh(false)}>{t('重试','Retry')}</button></p>}
          <label className="pref-row chat-rules"><input className="switch" name="guardrails" type="checkbox" checked={rules} onChange={e=>enable(e.target.checked)}/>
            {t('行为约束 · 启动执行端时附加','Instructions added when starting the provider')}</label>
          <textarea hidden={!rules} className="chat-rules-text" aria-label={t('行为约束内容','Instructions')} name="rules" rows={3} value={instructions} onChange={e=>write(e.target.value)}/>
          <div className="pref-row profile-actions">
            <small className="stretch">{edit.id==='default'?t('未指定配置时使用此项。','Used when no profile is specified.'):phrase({...edit,alias:alias||t('别名','Alias')})}</small>
            <Button tone="plain" onClick={() => { if (canLeaveProfile()) editModel(undefined) }}>{t('取消', 'Cancel')}</Button>
            <Button type="submit" tone="primary" disabled={busy}>{t('保存配置', 'Save profile')}</Button>
          </div>
        </form>
      </section>
    </>}
  </div>
}
