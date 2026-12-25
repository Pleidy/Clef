import { useEffect, useState } from 'react'
import {
  Button, Check, Choice, CircleAlert, Folder, Input, LockKeyhole, Plus, Radio, Tag, X,
} from '@clef/desktop-ui'
import type { TriggerConfig, TriggerItem } from '../ports'
import { useTask } from './actions'
import { t } from './language'
import { Cell, Foot, Heading, SettingRow, useExpansion } from './setting-row'

const api = window.clef
const inbox = '~/Library/Application Support/Clef/triggers/inbox/'
type Session = TriggerConfig['sessionStart']
const providers: Session['allowedProviders'] = ['codex', 'claude', 'gemini']
const date = (item: TriggerItem) => new Date(item.updatedAt).toLocaleString(document.documentElement.lang, { dateStyle: 'short', timeStyle: 'short' })

function Summary({ item }: { item: TriggerItem }) {
  const labels: Record<string, string> = {
    version: t('版本', 'Version'), buildNumber: t('构建号', 'Build'), cdHash: t('签名摘要', 'CD hash'),
    mode: t('验证方式', 'Verification'), teamId: t('团队 ID', 'Team ID'), series: t('系列', 'Series'),
    cwd: t('工作目录', 'Directory'), provider: t('执行端', 'Provider'), prompt: t('任务', 'Prompt'),
    modelProfile: t('模型配置', 'Profile'), permissionMode: t('权限', 'Access'), title: t('标题', 'Title'), body: t('内容', 'Body'),
    masterSessionId: t('主会话 ID', 'Lead session ID'), masterTitle: t('主会话标题', 'Lead title'),
    masterCwd: t('主工作目录', 'Lead directory'), masterSource: t('主会话来源', 'Lead source'),
  }
  return <dl className="trigger-summary">{Object.entries(item.summary!).map(([key, value]) =>
    <div key={key}><dt>{labels[key] ?? key}</dt><dd><code>{key === 'permissionMode'
      ? value === 'read-only' ? t('只读', 'Read only') : t('完全访问', 'Full access')
      : String(value)}</code></dd></div>)}</dl>
}

export default function Triggers() {
  const {row,show}=useExpansion()
  const [saved, setSaved] = useState<TriggerConfig>()
  const [draft, edit] = useState<TriggerConfig>()
  const [adding, setAdding] = useState(false)
  const [profile, setProfile] = useState('')
  const [items, setItems] = useState<TriggerItem[]>([])
  const { run, busy, message } = useTask()
  function reset(config: TriggerConfig) {
    edit(config)
    setAdding(false)
    setProfile('')
  }
  useEffect(() => {
    const refresh = async () => setItems(await api.triggerEvents())
    void run(async () => {
      const config = await api.triggerSettings()
      setSaved(config)
      edit(config)
      await refresh()
    })
    return api.onTriggerChanged(() => { void refresh() })
  }, [])
  const pending = items.filter(item => item.status === 'pending_approval')
  const history = items.filter(item => item.status !== 'pending_approval')
  const actions = {
    'app.install_local': t('安装本地应用', 'Install local app'),
    'session.start': t('启动会话', 'Start session'),
    notify: t('桌面通知', 'Desktop notification'),
  } as const
  const actionName = (key: string) => actions[key as keyof typeof actions] ?? key
  const policies = { deny: t('禁止', 'Deny'), confirm: t('需审批', 'Confirm'), auto: t('自动', 'Auto') }
  const states: Record<string, [string, string]> = {
    succeeded: [t('已执行', 'Executed'), 'positive'], failed: [t('执行失败', 'Failed'), 'negative'],
    rejected: [t('已拒绝', 'Rejected'), 'negative'], denied: [t('策略禁止', 'Denied by policy'), 'negative'],
    expired: [t('已过期', 'Expired'), ''], running: [t('执行中', 'Running'), 'active'],
    conflict: [t('请求冲突', 'Conflict'), 'warning'],
  }
  useEffect(()=>{
    if(row!=='triggers'&&saved)reset(saved)
  },[row])
  const dirty = JSON.stringify(saved) !== JSON.stringify(draft)
  const session = draft?.sessionStart
  const profiles = session?.allowedModelProfiles ?? []
  const update = (change: Partial<Session>) => edit({ ...draft!, sessionStart: { ...session!, ...change } })
  const permission = t('会话权限上限', 'Maximum access')
  const allowed = t('允许的执行端', 'Allowed providers')
  const folder = t('输入目录路径', 'Enter folder path')
  const title=t('本机文件投递监听','Listen for local file requests')
  if(!saved||!draft||!session)return <output>{message}</output>
  return <>
    <Heading title={t('事件监听','Triggers')}/>
    <div className="setting-box">
    <SettingRow id="triggers" icon={<Radio size={17}/>} title={title} hint={saved.enabled?t('监听中','Listening'):t('已停用','Off')}
      actions={<input type="checkbox" role="switch" className="switch" aria-label={title} checked={saved.enabled} disabled={busy} onChange={e=>{
        const enabled=e.target.checked
        void run(async()=>{
          const config=await api.triggerSettings({...saved,enabled})
          setSaved(config)
          edit({...draft,enabled:config.enabled})
          if(enabled)show('triggers')
        })
      }}/>}>
    {pending.length > 0 && <Heading title={t('待审批队列', 'Pending approval')}><Tag tone="amber">{pending.length}</Tag></Heading>}
    {pending.map(item => <article className="setting-card trigger-approval" key={item.id}>
      <div className="pref-row"><i className="cf-dot warning"/><Tag tone="amber">{actionName(item.action)}</Tag>
        <b className="stretch">{item.source}</b><time>{date(item)}</time></div>
      <Summary item={item}/>
      <footer className="pref-row">
        <small className="pref-row warning"><CircleAlert size={14}/>{t('来源由请求方自报，请核对内容', 'Sources are self-reported. Review the details.')}</small>
        <small className="stretch">{item.id}</small>
        {(['reject', 'approve'] as const).map(choice => <Button key={choice} disabled={busy}
          tone={choice === 'approve' ? 'primary' : 'danger'} onClick={() => run(async () => {
            const result = await api.triggerDecide(item.id, item.revision, choice)
            return states[result.status]?.[0] ?? result.status
          })}>{choice === 'approve' ? <><Check size={14}/>{t('批准', 'Approve')}</> : <><X size={14}/>{t('拒绝', 'Reject')}</>}</Button>)}
      </footer>
    </article>)}
    <div className="pref-row setting-card trigger-path"><Folder size={16}/>{t('投递目录','Inbox')}
      <small className="stretch clip" title={inbox}>{inbox}</small>
      <button className="quiet" onClick={()=>run(async()=>{
        await navigator.clipboard.writeText(inbox)
        return t('已复制','Copied')
      })}>{t('复制路径','Copy path')}</button></div>
    <fieldset disabled={busy} data-dirty={dirty}>
      <Heading title={t('动作审批策略', 'Action approval policies')}/>
      <div className="setting-card setting-cells trigger-policy">
        {(Object.keys(actions) as (keyof typeof actions)[]).map(key => {
          const label=actions[key]
          return <Cell key={key} label={label+(key==='app.install_local'?t(' · 不能自动批准',' · No auto-approval'):'')}>
            <div className="trigger-segment" role="group" aria-label={label}>
              {(Object.keys(policies) as (keyof typeof policies)[]).map(policy => {
                const locked = key === 'app.install_local' && policy === 'auto'
                return <button key={policy} disabled={locked} aria-pressed={draft.actions[key] === policy}
                  onClick={() => edit({ ...draft, actions: { ...draft.actions, [key]: policy } })}>
                  {locked && <LockKeyhole size={12}/>}{policies[policy]}</button>
              })}
            </div>
          </Cell>
        })}
      </div>
      <Heading title={t('会话启动安全边界','Session limits')}/>
      <div className="setting-card trigger-limits">
        <div className="setting-cells pair">
          <Cell label={permission}><Choice label={permission} value={session.maxPermissionMode}
            change={value=>update({maxPermissionMode:value as Session['maxPermissionMode']})}
            choices={[{id:'read-only',label:t('只读','Read only')},{id:'full-access',label:t('完全访问（需审批）','Full access (approval required)')}]}/></Cell>
          <Cell label={allowed}>
          <div className="pref-row" role="group" aria-label={allowed}>{providers.map(id => {
            const selected = session.allowedProviders.includes(id)
            return <button key={id} className="provider-chip" aria-pressed={selected} onClick={() =>
              update({ allowedProviders: providers.filter(p => p === id ? !selected : session.allowedProviders.includes(p)) })}>
              {selected && <Check size={13}/>}{id[0].toUpperCase() + id.slice(1)}
            </button>
          })}</div>
          </Cell>
        </div>
        <div className="setting-cells pair">
        <div className="trigger-dirs">
          <small><button className="pref-link" onClick={()=>setAdding(true)}><Plus size={14}/>{t('添加目录','Add folder')}</button>
            {t('允许的工作目录','Allowed directories')}</small>
          {!session.allowedCwds.length && <small className="warning">{t('未添加目录时将禁止通过触发器启动会话', 'No folders allowed. Triggers cannot start sessions.')}</small>}
          {session.allowedCwds.map((dir, index) => <div className="pref-row trigger-dir" key={index}>
            <Folder size={15}/><span className="clip" title={dir}>{dir}</span>
            <button aria-label={t('移除目录', 'Remove folder') + ' ' + dir} onClick={() =>
              update({ allowedCwds: session.allowedCwds.filter((_, i) => i !== index) })}><X size={15}/></button>
          </div>)}
          {adding && <form className="pref-row" onSubmit={e => {
            e.preventDefault()
            const path = String(new FormData(e.currentTarget).get('path')).trim()
            if (path) update({ allowedCwds: [...session.allowedCwds, path] })
            setAdding(false)
          }}>
            <Input autoFocus name="path" aria-label={folder} placeholder={folder} onKeyDown={e => {
              if (e.key === 'Escape') { e.preventDefault(); setAdding(false) }
            }}/>
            <Button onClick={() => setAdding(false)}>{t('取消', 'Cancel')}</Button>
            <Button type="submit" tone="primary">{t('添加', 'Add')}</Button>
          </form>}
        </div>
        <div><small>{t('允许的模型配置', 'Model profiles')}</small>
          <div className="pref-row trigger-profiles">
            <Input aria-label={t('允许的模型配置', 'Model profiles')} placeholder={t('输入名称后按回车', 'Name + Enter')}
              value={profile} onChange={e => setProfile(e.target.value)} onKeyDown={e => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
                if (profile.trim()) update({ allowedModelProfiles: [...profiles, profile.trim()] })
                setProfile('')
              }}/>
            {profiles.map((name, index) => <Tag key={index} tone="accent">{name}
              <button aria-label={t('移除', 'Remove') + ' ' + name} onClick={() =>
                update({ allowedModelProfiles: profiles.length === 1 ? undefined : profiles.filter((_, i) => i !== index) })}><X size={12}/></button>
            </Tag>)}
            {!profiles.length && <small>{t('不限制', 'Unrestricted')}</small>}
          </div>
        </div>
        </div>
      </div>
    </fieldset>
    {dirty&&<Foot note={t('有未保存的更改','Unsaved changes')}>
      <Button disabled={busy} onClick={()=>reset(saved)}>{t('重置','Reset')}</Button>
      <Button disabled={busy} tone="primary" onClick={()=>run(async()=>{
        const config=await api.triggerSettings(draft)
        setSaved(config)
        reset(config)
        return t('更改已保存','Changes saved')
      })}>{t('保存更改','Save changes')}</Button>
    </Foot>}
    <Foot note={t('最近触发记录','Recent triggers')+(!history.length?t('　暂无记录','　No recent triggers'):'')}/>
    <section className="trigger-timeline">
      {history.map(item => {
        const [label, tone] = states[item.status] ?? [item.status, '']
        return <div className="trigger-event" key={item.id}>
          <div className="pref-row"><i className={'cf-dot ' + tone}/><b>{actionName(item.action)}</b>
            <Tag>{item.source}</Tag><span className="stretch"/>
            <span className={'cf-tag ' + tone}>{label}</span><time>{date(item)}</time></div>
          <code>ID · {item.id}</code>
          {item.error && <div className="trigger-error">{item.error}</div>}
        </div>
      })}
    </section>
    </SettingRow>
    </div>
    <output>{message}</output>
  </>
}
