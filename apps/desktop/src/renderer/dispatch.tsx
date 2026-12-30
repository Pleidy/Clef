import { confirmModal } from './confirm-dialog'
import { useEvidence } from './extension-slots'
import { useModelCatalog } from './model-catalog'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { allowedExecution, Button, Check, ChevronDown, Choice, draftFor, Composer, Folder, Input, SquareTerminal, type Submission } from '@clef/desktop-ui'
import type { SessionRow, TaskSetup } from '../ports'
import { act, taskSettings, upload, useSetup, type OpenTask } from './task'
import { t } from './language'
import { selectedModels, destination } from './bound-models'
import { delegationHint, useDelegation } from './delegate'
import { coordination } from '../ports'
import { Brand } from './ui'
import './work.css'
import './dispatch.css'
import './chat.css'

const api = window.clef
function Project({ setup, project, label, pick }: { setup: TaskSetup; project: string; label: string; pick(path: string): void }) {
  const [filter, search] = useState('')
  const [recent, remember] = useState(setup.projects)
  const matches = recent.filter(p => (p.name + ' ' + p.projectId).toLowerCase().includes(filter.trim().toLowerCase()))
  const [manual, setManual] = useState(false)
  const [invalid, setInvalid] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  function choose(path: string) {
    menu.current!.hidePopover()
    if (path) {
      const ids: string[] = JSON.parse(localStorage.getItem('chat.recent') ?? '[]')
      localStorage.setItem('chat.recent', JSON.stringify([path, ...ids.filter(s => s !== path)].slice(0,16)))
      const item = recent.find(p => p.projectId === path) ?? { projectId: path, name: path.split('/').at(-1)! }
      remember([item, ...recent.filter(p => p.projectId !== path)])
    }
    pick(path)
  }
  return <>
    <Button popoverTarget="new-project" aria-label={t('工作区', 'Workspace')} title={project}>
      <Folder size={16}/><span className="clip">{label}</span><ChevronDown size={13}/>
    </Button>
    <div popover="auto" id="new-project" className="task-pop" ref={menu}
      onToggle={e => {
        if (e.currentTarget.matches(':popover-open')) e.currentTarget.querySelector('input')?.focus()
        else { search(''); setManual(false); setInvalid(false) }
      }} onKeyDown={e => {
        if (manual || !['ArrowDown','ArrowUp','Enter'].includes(e.key)) return
        const buttons = Array.from(e.currentTarget.querySelectorAll('button'))
        const i = buttons.indexOf(e.target as HTMLButtonElement)
        if (e.key === 'Enter') {
          if (i < 0 && matches.length) { e.preventDefault(); choose(matches[0].projectId) }
          return
        }
        e.preventDefault()
        buttons.at(i < 0 ? e.key === 'ArrowDown' ? 0 : -1 : (i + buttons.length + (e.key === 'ArrowDown' ? 1 : -1)) % buttons.length)?.focus()
      }}>
      <input type="search" aria-label={t('搜索项目','Search projects')} placeholder={t('搜索项目或路径','Search projects or paths')} value={filter} onChange={e => search(e.target.value)}/>
      <small>{matches.length ? t('最近使用','Recent') : t('没有匹配的项目','No matching projects')}</small>
      {matches.map(p => <button key={p.projectId} onClick={() => choose(p.projectId)} title={p.projectId}>
        <Folder size={15}/><span className="clip">{p.name}</span>
        {recent.some(q => q !== p && q.name === p.name) && <small className="clip">{p.projectId.split('/').slice(-3,-1).join('/')}</small>}
        <span className="stretch"/>{p.projectId === project && <Check size={15}/>}
      </button>)}
      <hr/>
      <button onClick={() => choose('')}>{t('临时工作区', 'Temporary workspace')}<span className="stretch"/>{!project && <Check size={15}/>}</button>
      <button onClick={async () => { try { const path = await api.selectProject(); if (path) choose(path) } catch { setManual(true); setInvalid(true) } }}>{t('选择文件夹…', 'Choose folder…')}</button>
      <button onClick={() => setManual(!manual)}>{t('手动输入路径', 'Enter path')}</button>
      {manual && <form onSubmit={async e => {
        e.preventDefault()
        const path = String(new FormData(e.currentTarget).get('path')).trim()
        try {
          const selected = await api.selectProject(path)
          if (selected) choose(selected)
        } catch { setInvalid(true) }
      }}>
        <Input autoFocus required name="path" placeholder={t('已有目录的绝对路径', 'Absolute path to an existing folder')}/>
        <button>{t('使用目录', 'Use folder')}</button>
        {invalid && <span role="alert">{t('无法选择此目录', 'Cannot select folder')}</span>}
      </form>}
    </div>
  </>
}

export default function NewChat({ open, visible, sessions, initialProject, example, clearExample, worker }: { worker?:import('../ports').WorkerDraft;example?:string; clearExample?():void; initialProject?: string; open: OpenTask; visible: boolean; sessions: SessionRow[] }) {
  const { proposal, delegate } = useDelegation(sessions)
  const { setup, error } = useSetup()
  const [picked, pick] = useState(initialProject)
  const [route, select] = useState<string>(() => localStorage.getItem('chat.provider') ?? '')
  const project = picked ?? setup?.project ?? ''
  const label = setup?.projects.find(p => p.projectId === project)?.name || project.split('/').at(-1) || t('临时工作区', 'Temporary workspace')
  const target = setup?.routes.find(p => p.id === route)?.id ?? setup?.routes[0]?.id
  const provider = setup?.routes.find(p => p.id === target)
  const evidence=useEvidence(provider)
  const draft = draftFor('new/' + project)
  const { draft: saved } = useSyncExternalStore(draft.subscribe, draft.read)
  const suggestion=saved.worker
  useEffect(() => {
    if (!setup || !example) return
    if (!draft.read().draft.prompt.trim()) draft.edit({prompt:example,worker})
    else void confirmModal({
      title: t('用派发示例替换当前草稿文字？', 'Replace the current draft with the example?'),
      confirmLabel: t('替换', 'Replace'),
    }).then(replace => { if (replace) draft.edit({prompt:example,worker}) })
    clearExample?.()
  },[setup,example])
  const findFiles = useCallback((_id: string, query: string) => api.taskFiles(project, query), [project])
  const catalog = useModelCatalog(provider, visible)
  if (!setup) return <div role="status">{error || t('正在读取工作区…', 'Loading workspace…')}</div>
  const profile = saved.execution?.routeId === target ? saved.selectedProfile : undefined
  const { presets, initial, capabilities } = taskSettings(provider, { target, profile }, catalog.models, false)
  function setProfile(id: string) {
    const chosen = taskSettings(provider, { profile: id || undefined }, catalog.models, false)
    draft.edit({ execution: chosen.initial, selectedProfile: id || undefined })
  }
  async function send(message: Submission) {
    // A fast first send can beat the model catalog IPC. Resolve the same selection as the picker.
    if (target && !catalog.models.length) {
      const settings = taskSettings(provider, { profile: message.execution.profile }, await catalog.ready(), false)
      const model = message.execution.model ?? settings.initial.model
      const execution = allowedExecution(settings.capabilities(model), { ...message.execution, model })
      message = { ...message, execution }
    }
    const taskId = message.operationId ?? crypto.randomUUID()
    const label = message.prompt.trim().split('\n')[0].slice(0, 48) || message.references[0] || message.attachments[0].name
    const prompt = [message.prompt, ...message.references.map(file => '@' + file)].filter(Boolean).join('\n')
    async function start(coordinate: boolean) {
      const result = await act({ kind: 'dispatch', runId: label + ' · ' + taskId.slice(0, 6), taskId, label,
        prompt: coordinate ? t(coordination.zh, coordination.en) + '\n' + prompt : prompt,
        attachments: coordinate ? [] : message.attachments.map(a => a.id), projectId: project || undefined,
        isolation: 'auto', execution: destination(provider,message.execution) }, { operationId: taskId })
      return { runId: result.runId!, sessionId: result.sessionId!, attemptId: result.attemptId! }
    }
    let root: Awaited<ReturnType<typeof start>> | undefined
    if (await delegate(message, setup!, target!, project, async () => root = await start(true))) {
      open(root!.runId, root!.sessionId)
      return
    }
    const result = await start(false)
    open(result.runId!, result.sessionId!)
  }
  return <main className="chat-start">
    <div className="chat-greeting"><Brand/><h1>{project ? t('你想让我们在 ' + label + ' 中构建什么？', 'What should we build in ' + label + '?') :
      t('你想让我们构建什么？', 'What should we build?')}</h1></div>
    <div className="chat-dock">
      {suggestion&&<div className="md-line md-proposed"><span>{t('子会话草稿','Worker draft')} · {suggestion.routeId} · {suggestion.model} · {suggestion.effort}</span>
        <button onClick={()=>draft.edit({worker:undefined})}>{t('移除配置','Remove suggestion')}</button></div>}
      {proposal}
      {!provider && <p role="alert">{t('请选择可用的执行端', 'Choose an available provider')}</p>}
      {provider && <Composer evidence={evidence} modelCatalog={catalog.status} modelOptions={selectedModels(provider)} hint={text => delegationHint(setup.routes, text, provider.id)} sessionId={'new/' + project} busy={false} autoFocus toolbar={<></>}
        beforeModel={<Choice label={t('执行端', 'Provider')} value={target ?? ''} choices={setup.routes.map(p => ({ id: p.id, label: p.name }))}
          change={id => { select(id); localStorage.setItem('chat.provider', id); draft.edit({ execution: undefined, selectedProfile: undefined }) }}>{provider.name}<ChevronDown size={12}/></Choice>}
        placeholder={t('随心输入', 'Ask anything')} profiles={presets} onProfile={setProfile} targets={setup.routes}
        execution={initial} capabilities={capabilities} onDictate={api.dictate} onUpload={upload} preview={api.previewAttachment}
        findFiles={project ? findFiles : undefined} onSubmit={send}/>}
      <div className="chat-location"><SquareTerminal size={15}/>{t('此计算机', 'This computer')}
        <Project {...{ setup, project, label, pick }}/>
      </div>
    </div>
  </main>
}
