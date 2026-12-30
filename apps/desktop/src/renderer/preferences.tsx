import { useEffect, useState } from 'react'
import type { FilePage, ProjectList } from '@clef/contracts'
import { Button, Choice, CircleHelp, Ellipsis, Folder, FolderMinus, Input, Pencil, Plug, Plus, RefreshCw, Smartphone, Tag } from '@clef/desktop-ui'
import type { Preferences, SleepSettings } from '../ports'
import { extensions } from '../extensions/renderer'
import { useExtensions } from './extension-state'
import { useTask } from './actions'
import { Heading, SettingRow, useExpansion, useSettingTarget } from './setting-row'
import { t } from './language'

const api=window.clef

export function Projects() {
  const [projects,list]=useState<ProjectList>([])
  const [prefs,set]=useState<Preferences>()
  const [name,rename]=useState('')
  const {row,show}=useExpansion()
  const {busy,message,run}=useTask()
  const ref=useSettingTarget('folders')
  async function refresh(){
    list(await api.projects())
    set(await api.preferences())
  }
  useEffect(()=>{void run(refresh)},[])
  const muted=prefs?.muted??[]
  const extra=muted.filter(path=>!projects.some(p=>p.projectId===path))
  const help=t('关闭后将静音该项目的桌面通知，待办仍显示在「需要你」。','Mute desktop notifications for a project. Requests stay in Needs you.')
  const policy=t('同工作区写入冲突时','Concurrent writes in the same workspace')
  return <>
    <div className="pref-title"><h1>{t('项目','Projects')}</h1>
      <button className="pref-link" disabled={busy} onClick={()=>run(async()=>{if(await api.selectProject())await refresh()})}>
        <Plus size={14}/>{t('添加项目','Add project')}</button></div>
    <div ref={ref}>
      <div className="project-note"><span title={help}>{t('通知','Notifications')} <CircleHelp size={14}/></span></div>
      <div className="setting-box project-list">
        {[...projects,...extra.map(projectId=>({projectId,name:projectId.split('/').at(-1)!}))].map(({projectId,name:label},i)=>{
          const active=prefs?.project===projectId
          const id='project-'+encodeURIComponent(projectId)
          const editing=row==='rename-'+id
          return <SettingRow key={id} id={id} icon={<Folder size={17}/>}
            title={editing?<form className="pref-row" data-dirty={name!==label} onSubmit={e=>{
              e.preventDefault()
              void run(async()=>{
                list(await api.projects({kind:'projectRename',projectId,name:name.trim()}))
                show(undefined,true)
              })
            }}>
              <Input autoFocus required value={name} aria-label={t('项目名','Project name')} onChange={e=>rename(e.target.value)}/>
              <Button onClick={()=>show(undefined,true)}>{t('取消','Cancel')}</Button>
              {name!==label&&<Button type="submit" tone="primary" disabled={busy}>{t('保存','Save')}</Button>}
            </form>:<><b className="clip">{label}</b>{active&&<Tag>{t('默认','Default')}</Tag>}</>}
            hint={<code title={projectId}>{projectId}</code>}
            actions={<>
              <input type="checkbox" className="switch" aria-label={label+t(' 通知',' notifications')} disabled={busy} checked={!muted.includes(projectId)}
                onChange={e=>{
                  const silent=!e.target.checked
                  void run(async()=>{await api.mute(projectId,silent);set(await api.preferences())})
                }}/>
              <div className="project-menu">{i<projects.length&&!editing&&<Choice label={label+t(' 更多',' menu')} value="" disabled={busy}
                choices={[
                  {id:'rename',icon:<Pencil/>,label:t('重命名','Rename')},
                  ...active?['Codex','Claude'].map(tool=>({id:tool,icon:<Plug/>,label:t('为 '+tool+' 注册 MCP','Register MCP for '+tool)})):
                    [{id:'default',icon:<Folder/>,label:t('设为默认','Set as default')}],
                  {id:'remove',icon:<FolderMinus/>,warning:true,label:t('移出列表','Remove from list'),detail:t('保留项目文件','Keep project files')},
                ]} change={async action=>{
                  if(action==='rename'){if(await show('rename-'+id))rename(label);return}
                  void run(async()=>{
                    if(action==='default')list(await api.defaultProject(projectId))
                    else if(action==='remove')list(await api.projects({kind:'projectRemove',projectId}))
                    else return await api.registerMcp(action==='Codex'?'codex':'claude')?
                      t('已写入项目配置，重新打开执行端后生效。','Saved. Restart the provider to apply it.'):
                      t('同名配置已存在，保留原条目。','An entry with this name already exists. Kept the original.')
                    set(await api.preferences())
                  })
                }}><Ellipsis size={18}/></Choice>}</div>
            </>}/>
        })}
      </div>
    </div>
    <output>{message}</output>
    <Heading title={t('工作区','Workspace')}/>
    {prefs&&<div className="setting-box">
      <SettingRow id="conflict" title={policy} actions={<Choice label={policy} value={prefs.workspaceConflictPolicy}
        choices={[{id:'parallel',label:t('并行（默认）','Parallel (default)')},{id:'queue',label:t('排队','Queue')},{id:'worktree',label:t('独立工作树','Separate worktree')}]}
        change={value=>run(async()=>set(await api.preferences(value as Preferences['workspaceConflictPolicy'])))}/>}/>
      <SettingRow id="worktree" title={t('工作树根目录','Worktree directory')} hint={<code title={prefs.worktreeRoot}>{prefs.worktreeRoot??t('项目内 .clef/worktrees/','Project .clef/worktrees/')}</code>}
        actions={<>{prefs.worktreeRoot&&<button className="quiet" onClick={()=>run(async()=>set(await api.preferences(undefined,'default')))}>{t('恢复默认','Reset')}</button>}
          <button className="pref-link" onClick={()=>run(async()=>set(await api.preferences(undefined,'choose')))}>{t('选择目录…','Choose folder…')}</button></>}/>
    </div>}
    <div className="pref-hint">{t('自定义目录请选择项目外的文件夹，仅对新工作树生效。','Choose a folder outside the project. Only new worktrees use it.')}</div>
  </>
}

export function General({visible,languageChanged}:{visible:boolean;languageChanged():void}) {
  const states=useExtensions()
  const [prefs,set]=useState<Preferences>()
  const [sleep,update]=useState<SleepSettings>()
  const [editors,setEditors]=useState<Extract<FilePage['result'],{kind:'editors.list'}>['editors']>([])
  const [editor,choose]=useState(localStorage.editor??'')
  const [theme,select]=useState(localStorage.theme??'light dark')
  const {busy,message,run}=useTask()
  async function detect(){
    const result=await api.fileQuery({kind:'editors.list'})
    if(result.kind==='editors.list')setEditors(result.editors)
  }
  useEffect(()=>{if(visible)void run(async()=>{
    set(await api.preferences())
    update(await api.sleepSettings())
    await detect()
  })},[visible])
  if(!prefs)return <output>{message}</output>
  function shortcut(value:string){
    void run(async()=>{
      if(await api.saveShortcut(value))set(current=>current&&({...current,shortcut:value}))
      else return t('组合键不可用或已被占用，请换一组。','Shortcut unavailable or in use. Try another.')
    })
  }
  const login=t('登录后启动','Open at login')
  const key=t('全局快捷键','Global shortcut')
  const themeTitle=t('主题','Theme'),language=t('语言','Language'),editorTitle=t('默认编辑器','Default editor')
  return <>
    <Heading title={t('外观','Appearance')}/>
    <div className="setting-box">
      <SettingRow id="appearance" title={themeTitle} actions={<Choice label={themeTitle} value={theme}
        choices={[{id:'light dark',label:t('跟随系统','System')},{id:'light',label:t('浅色','Light')},{id:'dark',label:t('深色','Dark')}]}
        change={value=>{localStorage.theme=document.documentElement.style.colorScheme=value;select(value)}}/>}/>
      <SettingRow id="language" title={language} actions={<Choice label={language} value={document.documentElement.lang}
        choices={[{id:'zh-CN',label:'简体中文'},{id:'en',label:'English'}]} change={value=>{
          localStorage.language=document.documentElement.lang=value
          void api.setLanguage(value)
          languageChanged()
        }}/>}/>
    </div>
    <Heading title={t('启动与快捷键','Startup & shortcuts')}/>
    <div className="setting-box">
      <SettingRow id="startup" title={login} actions={<input type="checkbox" className="switch" aria-label={login} checked={prefs.login}
        onChange={async e=>set({...prefs,login:await api.setLogin(e.target.checked)})}/>}/>
      <SettingRow id="shortcut" title={key} actions={<input className="shortcut" readOnly aria-label={key} value={prefs.shortcut} placeholder={t('未设置','Not set')}
        title={t('按下组合键，退格可清除。','Press a key combination. Backspace clears it.')} onKeyDown={e=>{
          if(e.key==='Tab'||e.key==='Escape')return
          e.preventDefault()
          if(e.key==='Backspace')return shortcut('')
          const modifiers=[e.metaKey&&'Command',e.ctrlKey&&'Control',e.altKey&&'Alt',e.shiftKey&&'Shift'].filter(Boolean)
          const code=e.code.replace(/^(Key|Digit)/,'')
          if(modifiers.length&&/^([A-Z0-9]|Space|F\d+)$/.test(code))shortcut([...modifiers,code].join('+'))
        }}/>}/>
      <SettingRow id="editor" title={editorTitle} actions={<>
        <button className="editor-refresh" aria-label={t('重新检测编辑器','Refresh editors')} onClick={()=>run(detect)}><RefreshCw size={14}/></button>
        <Choice label={editorTitle} value={editor} choices={[{id:'',label:t('未设置','Not set')},...editors.map(e=>({id:e.id,label:e.name}))]}
          change={value=>choose(localStorage.editor=value)}/></>}/>
    </div>
    <output>{message}</output>
    <Heading title={t('睡眠','Sleep')}/>
    {sleep&&<div className="setting-box">
      {([
        ['power','preventSleep',t('运行任务时保持唤醒','Keep awake during tasks'),sleep.onBattery&&sleep.preventSleep?t('电池供电，接电后生效','On battery · Plug in to activate'):t('仅接通电源时','Only when plugged in')],
        ['sleep','idleSleep',t('空闲 30 分钟后休眠执行端','Sleep idle providers after 30 minutes'),t('仅支持续接的执行端','Resumable providers only')],
      ] as const).map(([id,key,title,hint])=><SettingRow key={id} id={id} title={title} hint={hint} actions={
        <input type="checkbox" className="switch" aria-label={title} checked={sleep[key]} disabled={busy} onChange={e=>{
          const enabled=e.target.checked
          void run(async()=>update(await api.sleepSettings({key,enabled})))
        }}/>}/>)}
    </div>}
    {extensions.some(e=>e.connectivity&&states[e.manifest.id]?.phase==='running')&&<div className="pref-hint"><Smartphone size={14}/>{t('合盖或电脑进入睡眠后，手机可能无法连接 Clef。','Closing the lid or putting this Mac to sleep may interrupt phone access.')}</div>}
  </>
}
