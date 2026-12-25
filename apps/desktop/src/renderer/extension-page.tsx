import { createContext, useContext, useState, type ReactNode } from 'react'
import { related } from '../extensions/manifest'
import type { RendererExtension } from '../extensions/renderer'
import type { ExtensionStates, Route } from '../ports'
import { t } from './language'
import './extension-cards.css'

type Action='enable'|'disable'|'clear'
type Phase=ExtensionStates[string]['phase']
export function phaseText(phase:Phase) {
  switch(phase) {
    case 'disabled':return t('已停用','Disabled')
    case 'starting':return t('正在启用…','Enabling…')
    case 'stopping':return t('正在停用…','Disabling…')
    case 'failed':return t('未启动','Failed to start')
    case 'stopFailed':return t('停用失败','Failed to stop')
    case 'running':return t('已启用','Enabled')
  }
}
const Header=createContext<{title:string;summary:string;control:ReactNode;phase:Phase}>(null!)
export function ExtensionHeader({children,pending}:{children?:ReactNode;pending?:boolean}) {
  const {title,summary,control,phase}=useContext(Header)
  return <header className="extension-header">
    <div className="pref-title"><h1>{title}</h1>{children}
      {control&&<label>{pending&&phase==='running'?t('待设置','Setup required'):phaseText(phase)}{control}</label>}
    </div>
    <p className="pref-summary">{summary}</p>
  </header>
}

export function ExtensionPage({entry,entries,states,open,visible}:{
  entry:RendererExtension;entries:RendererExtension[];states:ExtensionStates;open(route:Route):void;visible:boolean
}) {
  const [confirm,ask]=useState<{action:Action;title:string;body:string;button:string}>()
  const [clearFailed,setClearFailed]=useState<string>()
  const {manifest,Page,Intro}=entry
  const {id,data}=manifest
  const state=states[id]
  if(!state)return null
  const {phase}=state
  const busy=phase==='starting'||phase==='stopping'
  const title=t(...manifest.name)
  const manifests=entries.map(e=>e.manifest)
  const name=(key:string)=>t(...manifests.find(m=>m.id===key)!.name)
  const missing=manifest.requires.filter(key=>states[key].phase==='disabled')
  const storage=data.storage.flatMap(key=>key.endsWith('*') ? Object.keys(localStorage).filter(k=>k.startsWith(key.slice(0,-1))) :
    localStorage.getItem(key)!==null?[key]:[])
  async function apply(action:Action) {
    ask(undefined)
    setClearFailed(undefined)
    if(action!=='clear')return window.clef.manageExtension(id,action)
    try{
      await window.clef.manageExtension(id,action)
      for(const key of storage)localStorage.removeItem(key)
    }catch{setClearFailed(id)}
  }
  async function toggle(enable:boolean) {
    const action=enable?'enable':'disable'
    const others=related(manifests,id,enable).filter(key=>key!==id&&(states[key].phase==='disabled')===enable)
    const warning=enable?'':(await Promise.all([...others,id].filter(key=>states[key].phase==='running')
      .map(key=>entries.find(e=>e.manifest.id===key)?.disconnectWarning?.()))).join('')
    if(!others.length&&!warning)return apply(action)
    const names=[title,...others.map(name)].join(t('和',' and '))
    const requires=enable?title:others.map(name).join(t('、',', '))
    const required=enable?others.map(name).join(t('、',', ')):title
    const dependency=others.length?t(requires+'依赖'+required+'。',requires+' requires '+required+'. '):''
    ask({action,title:enable?t('启用'+names+'？','Enable '+names+'?'):t('停用'+names+'？','Disable '+names+'?'),
      body:enable ? entry.enableMessage?.()??dependency+t('启用后可继续使用原有设置。','Your existing settings will be used.') :
        (warning?warning+'\n\n':dependency)+(entry.disableMessage?.()??t('停用后数据和设置都会保留。','Your data and settings will be kept.')),
      button:others.length>1 ? (enable?t('全部启用','Enable all'):t('全部停用','Disable all')) :
        enable?t('启用这两项','Enable both'):others.length?t('停用这两项','Disable both'):t('停用','Disable')})
  }
  const control=state.managed&&<input type="checkbox" role="switch" className="switch" aria-label={title} disabled={busy}
    checked={phase!=='disabled'&&phase!=='starting'} onChange={e=>void toggle(e.target.checked)}/>
  const retained=<>
    {missing.length>0&&<p className="extension-requires">{t('需要先启用'+missing.map(name).join('、')+'。','Requires '+missing.map(name).join(', ')+'.')}</p>}
    {clearFailed===id?<div className="extension-failure">{t('清除失败。','Could not clear data.')}
      <button onClick={()=>void apply('clear')}>{t('重试','Retry')}</button></div>:
      (state.hasData||storage.length>0)&&<div className="extension-retained">{t('数据已保留','Data retained')}
      <button onClick={()=>ask({action:'clear',title:t('清除「'+title+'」的数据？','Clear data for '+title+'?'),
        body:entry.clearMessage?.(state.count??0)??t(...data.description)+t('删除后无法恢复。',' This can’t be undone.'),button:t('清除数据','Clear data')})}>
        {t('清除数据…','Clear data…')}</button></div>}
  </>
  const failed=phase==='failed'||phase==='stopFailed'
  return <Header.Provider value={{title,summary:t(...(phase==='disabled'&&manifest.disabledSummary||manifest.summary)),control,phase}}>
    <div className="extension-page" aria-busy={busy}>
      {!state.managed||phase==='running'||phase==='stopping'?<Page open={open} visible={visible}/>:<>
        <ExtensionHeader/>
        {failed?<div className="extension-failure">{phase==='failed'?t('启动失败，无法使用'+title+'。','Could not start '+title+'.'):t('停用失败。','Could not disable this extension.')}
          <button onClick={()=>void apply(phase==='failed'?'enable':'disable')}>{t('重试','Retry')}</button></div>:
          phase==='disabled'&&(Intro?<Intro>{retained}</Intro>:retained)}
      </>}
    </div>
    {confirm&&<dialog className="extension-confirm" aria-label={confirm.title} ref={node=>{if(node&&!node.open)node.showModal()}}
      onCancel={e=>{e.stopPropagation();ask(undefined)}}>
      <h2>{confirm.title}</h2><p>{confirm.body}</p>
      <footer><button onClick={()=>ask(undefined)}>{t('取消','Cancel')}</button>
        <button data-action={confirm.action} onClick={()=>void apply(confirm.action)}>{confirm.button}</button></footer>
    </dialog>}
  </Header.Provider>
}
