import { useEffect, useRef, useState } from 'react'
import type { AdminResult } from '@clef/contracts'
import { Button, Check, RefreshCw, Undo2 } from '@clef/desktop-ui'
import { admin, OperationError } from './actions'
import { t } from './language'
import { names } from './models'
import { Heading, useSettingTarget } from './setting-row'
import { showDialog } from './ui'
import './integration-updates.css'

type Plan = Extract<AdminResult, { kind:'integrationUpdates' }>
const pending = (plan:Plan) => plan.targets.filter(row=>row.entries.length)
const check = () => admin({kind:'integrationUpdates'},'integrationUpdates')
const failure = (error:unknown) => error instanceof OperationError && error.message.includes('stale-preview')
  ? t('配置已变化，请重新检查后再更新。','Configuration changed. Check again before updating.')
  : t('未能完成操作，请在设置的“集成”页面重新检查。','Could not complete the operation. Check again in Settings → Integrations.')

async function apply(plan:Plan) {
  const result=await admin({kind:'updateIntegrations',revision:plan.revision},'applied')
  if (result.transactionId) localStorage.integrationUpdateUndo=result.transactionId
  localStorage.integrationDeferred=plan.fingerprint
}

function Changes({plan}:{plan:Plan}) {
  const labels:Record<string,string>={skill:t('派发技能','Dispatch skill'),mcp:'MCP',extension:t('扩展','Extension'),
    statusLine:t('状态栏','Status line'),config:t('配置文件','Configuration')}
  const skipped=plan.targets.filter(row=>row.skipped.length)
  return <>
    {!!pending(plan).length && <ul className="integration-changes">
      {pending(plan).map(row=><li key={row.driver}><b>{names[row.driver]}</b>
        <span>{row.entries.map(id=>labels[id]).join(t('、',', '))}</span></li>)}
    </ul>}
    {plan.targets.some(row=>row.entries.includes('skill')) && <p>{t(
      '派发和审查默认沿用执行端的权限设置。明确指定的只读限制仍然有效。',
      'Tasks and reviews use the target provider’s permissions by default. Explicit read-only restrictions still apply.',
    )}</p>}
    {!!skipped.length && <p>{t('保留原配置，已跳过','Skipped to preserve existing settings')}
      {' · '}{skipped.map(row=>names[row.driver]+' ('+row.skipped.map(id=>labels[id]).join(', ')+')').join(t('、',', '))}</p>}
  </>
}

// Only the main window checks on startup. Deferral follows the template
// fingerprint, so unrelated Clef builds never re-open the same prompt.
export default function IntegrationPrompt({ready}:{ready:boolean}) {
  const checked=useRef(false)
  const [plan,setPlan]=useState<Plan>()
  const [busy,setBusy]=useState(false)
  const [message,setMessage]=useState('')
  const [done,setDone]=useState(false)
  useEffect(()=>{
    if (!ready || checked.current) return
    let cancelled=false
    let timer=window.setTimeout(scan,800)
    function scan() {
      if (document.querySelector('dialog:modal')) {
        timer=window.setTimeout(scan,800)
        return
      }
      void check().then(next=>{
        if (cancelled) return
        if (document.querySelector('dialog:modal')) {
          timer=window.setTimeout(scan,800)
          return
        }
        checked.current=true
        if (pending(next).length && next.fingerprint!==localStorage.integrationDeferred) setPlan(next)
      }).catch(()=>{ /* Offline checks can be retried from Settings. */ })
    }
    return ()=>{cancelled=true;clearTimeout(timer)}
  },[ready])
  useEffect(()=>{
    if (!done) return
    const timer=setTimeout(()=>setDone(false),5000)
    return ()=>clearTimeout(timer)
  },[done])
  if (done) return <div className="integration-saved" role="status"><Check size={16}/>{updated()}</div>
  if (!plan || !ready) return null
  function later() {
    if (!plan || busy) return
    localStorage.integrationDeferred=plan.fingerprint
    setPlan(undefined)
  }
  return <dialog ref={showDialog} className="integration-prompt" aria-labelledby="integration-title"
    onCancel={event=>{event.preventDefault();later()}}>
    <header><span><RefreshCw size={19}/></span><h2 id="integration-title">{t('更新客户端集成？','Update client integrations?')}</h2></header>
    <p>{t('Clef 有新的接入配置。确认后将备份并更新以下项目。','Clef has new integration settings. These items will be backed up and updated.')}</p>
    <Changes plan={plan}/>
    <p>{t('也可以稍后在“设置 → 集成”中一键更新。','You can also update later in Settings → Integrations.')}</p>
    {message && <p role="alert">{message}</p>}
    <footer><Button disabled={busy} onClick={later}>{t('稍后','Later')}</Button>
      {!message && <Button tone="primary" disabled={busy} onClick={async()=>{
        setBusy(true)
        try {await apply(plan);setPlan(undefined);setDone(true)}
        catch(error){setMessage(failure(error))}
        finally{setBusy(false)}
      }}>{busy?t('正在更新…','Updating…'):t('立即更新','Update now')}</Button>}
    </footer>
  </dialog>
}

const updated=()=>t('已更新。重新打开相关客户端以加载新配置。','Updated. Reopen the affected clients to load the changes.')

export function IntegrationUpdates({targets,busy,run,refresh}:{
  targets: Extract<AdminResult,{kind:'integrations'}>['targets']
  busy:boolean
  run:(fn:()=>Promise<string|void>)=>Promise<void>
  refresh:()=>Promise<void>
}) {
  const [plan,setPlan]=useState<Plan>()
  const [note,setNote]=useState('')
  const [undo,setUndo]=useState<string|undefined>(localStorage.integrationUpdateUndo)
  const target=useSettingTarget('updates')
  useEffect(()=>{
    let stopped=false
    if (targets.length) void check().then(p=>{if (!stopped) setPlan(p)})
      .catch(()=>{if (!stopped) {setPlan(undefined);setNote(t('检查失败，请重试。','Check failed. Try again.'))}})
    return ()=>{stopped=true}
  },[targets])
  const count=plan && pending(plan).length
  function action(kind:'update'|'undo'|'check') {
    void run(async()=>{
      setNote('')
      try {
        if (kind==='check') {setPlan(await check());return}
        if (kind==='update' && plan) {
          await apply(plan)
          setUndo(localStorage.integrationUpdateUndo)
          setNote(updated())
        } else if (kind==='undo' && undo) {
          await admin({kind:'undo',transactionId:undo},'applied')
          delete localStorage.integrationUpdateUndo
          setUndo(undefined)
          setNote(t('已恢复更新前的集成配置。','Previous integration settings restored.'))
        }
        setPlan(undefined)
        await refresh()
      } catch(error) {
        setPlan(undefined)
        setNote(error instanceof OperationError && error.message.includes('integration-changed')
          ? t('配置已被修改，无法安全撤销。','Settings have changed and cannot be safely restored.') : failure(error))
      }
    })
  }
  return <>
    <Heading title={t('客户端集成更新','Client integration updates')}>
      <button className="pref-link" disabled={busy} onClick={()=>action('check')}><RefreshCw size={14}/>{t('检查更新','Check for updates')}</button>
    </Heading>
    <div ref={target} data-setting="updates" className="setting-box integration-panel">
      <div className="pref-row"><b className="stretch">{count ? t(count+' 个客户端可更新',count+' client updates available')
        : !plan ? t('客户端配置','Client settings') : plan.targets.length ? t('没有可直接更新的项目','No automatic updates available')
        : t('暂无可用更新','No updates available')}</b>
        {undo && <button className="quiet" disabled={busy} onClick={()=>action('undo')}><Undo2 size={14}/>{t('撤销上次更新','Undo last update')}</button>}
        {!!count && <Button tone="primary" disabled={busy} onClick={()=>action('update')}>{t('一键更新','Update all')}</Button>}
      </div>
      {plan && <Changes plan={plan}/>}
      {note && <p role="status">{note}</p>}
    </div>
  </>
}
