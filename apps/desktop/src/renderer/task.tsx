import { t, explanation } from './language'
import { chooseEffort } from '@clef/client-runtime'
import { Suspense, useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useVisibleClock, Choice, draftFor, ChevronDown, X, Composer, GitBranch, type Submission } from '@clef/desktop-ui'
import { CHAT_APPROVAL_MODES, DEFAULT_CHAT_APPROVAL, type AgentTask, type Execution, type ProviderCapabilities } from '@clef/contracts'
import { type DispatchContext, type SessionRow, type TaskAction, type TaskInfo, type TaskModel, type TaskRoute, type TaskSetup } from '../ports'
import { useProviders, providerStatus } from './onboarding'
import { perform } from './actions'
import { ownershipText } from './external-history'
import { quotaRecovery, sessionStateLabel, status } from './model'
import { cachedModels, useModelCatalog } from './model-catalog'
import { selectedModels, selectedRoute, destination } from './bound-models'
import { PaneModel } from './home/pane'
import { useEvidence } from './modeldial-view'
import { ChildResult, delegationHint, useDelegation } from './delegate'
import './task.css'

const api = window.clef
export type OpenTask = (run: string, session: string) => void

function reason(code: string) {
  const reasons: Record<string, string> = {
    'project-inaccessible': t('工作区不存在或无法访问，请重新选择。','Workspace unavailable. Choose another folder.'),
    'git-required': t('派发独立工作树需要 Git 项目，请先选择已有仓库。','Select a Git repository for worktree delegation.'),
    'unsafe-worktree-root': t('工作树目录不可用，请检查设置中的根目录。','Check the worktree directory in Settings.'),
    'stale-dependency': t('依赖状态有变化，请重新核对。','Dependency changed. Review again.'),
    'native-busy': t('会话正被占用，请排队或稍后再发。', 'Session in use. Queue a message or try again later.'),
    'not-queued': t('这条消息已不在队列中', 'This message is no longer queued'), 'workspace-busy': t('工作区正在使用中', 'Workspace busy. Choose a separate worktree.'),
    'unknown-model-profile': t('模型配置不存在，请重新选择。', 'Choose an existing model profile.'),
    'unsupported-command': t('当前执行端不支持这个命令', 'Command unsupported by this provider'),
    'stale-attempt': t('会话已更新，请重新打开', 'Session changed. Reopen it.'), 'inactive-parent': t('当前会话已关闭，无法委派', 'Cannot delegate from a closed session'),
    'provider-disabled': t('执行端已停用', 'Enable this provider in Settings.'), 'engine-updating': t('引擎正在更新', 'Engine updating'), archived: t('会话已归档', 'Session archived')
  }
  return reasons[code] ?? explanation(code)
}
export async function act(action: TaskAction, context?: DispatchContext) {
  const result = await api.taskAction(action, context).catch(() => {
    throw new Error(t('未收到操作回执，请检查引擎连接和会话状态。', 'No receipt. Check the engine connection and session status.'))
  })
  if (result.status === 'rejected') throw new Error(reason(result.reason))
  if (result.status !== 'accepted') throw new Error(t('未收到操作回执', 'No receipt received'))
  return result
}

export async function upload(_session: string, file: File) {
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
  const { ref } = await act({ kind: 'attachment.save', name: file.name, data })
  const image = file.type.startsWith('image/')
  const digest = image ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())),
    byte => byte.toString(16).padStart(2,'0')).join('') : undefined
  return { id: ref!, name: file.name, image, digest }
}

// Panes mount together. Share the in-flight project scan, never a stale settings snapshot.
const setupRequests = new Map<string, Promise<TaskSetup>>()
function readSetup() {
  const recent = localStorage.getItem('chat.recent') ?? '[]'
  let request = setupRequests.get(recent)
  if (!request) {
    request = api.taskSetup(JSON.parse(recent)).finally(() => setupRequests.delete(recent))
    setupRequests.set(recent, request)
  }
  return request
}

export function useSetup(disconnected = false) {
  const [setup, set] = useState<TaskSetup>()
  const [error, fail] = useState('')
  useEffect(() => {
    if (disconnected) return
    let current = 0
    const reload = () => {
      const request = ++current
      fail('')
      void readSetup().then(value => {
        if (request === current) set(value)
      }, () => { if (request === current) fail(t('无法读取项目与执行端，请检查引擎连接。', 'Check the engine connection to load projects and providers.')) })
    }
    reload()
    window.addEventListener('clef:settings-closed', reload)
    return () => { current++; window.removeEventListener('clef:settings-closed', reload) }
  }, [disconnected])
  return { setup, error }
}

type SessionInfo = TaskInfo['info']
type Capabilities = ProviderCapabilities & { recommendedEffort?: string }
export type Options = { target?: string; profile?: string; isolation?: AgentTask['isolation'] }
export function taskSettings(provider: TaskRoute | undefined, options: Options, catalog: TaskModel[], exec: boolean, info?: SessionInfo, row?: SessionRow) {
  const target = provider?.id
  const presets = provider?.presets ?? []
  const preset = presets.find(p => p.id === (options.profile ?? 'default'))
  const initial: Execution = { routeId: target!, profile: options.profile ? preset?.id : undefined,
    model: preset?.model || provider?.defaultModel || catalog.find(m => m.isDefault)?.id,
    effort: preset?.effort,
    fast: preset?.fast, permissionMode: (options.profile || preset?.permissionMode === 'plan' || preset?.permissionMode === 'read-only')
      ? preset?.permissionMode ?? DEFAULT_CHAT_APPROVAL : DEFAULT_CHAT_APPROVAL }
  const bound = selectedModels(provider)
  const same = row && (row.provider === target || provider?.groups?.some(g => g.routeId === (row.bindingRoute ?? row.provider)))
  if (info && same) {
    const saved = info.execution
    initial.model = saved?.model ?? row.model
    initial.profile = saved?.profile
    initial.effort = saved?.effort
    initial.fast = saved?.fast
    initial.permissionMode = saved?.permissionMode ?? row.permissionMode ?? initial.permissionMode
  }
  if (bound) {
    const service = same && info ? provider?.groups?.find(g => g.routeId === (row?.bindingRoute ?? row?.provider))?.serviceId : preset?.serviceId
    const chosen = bound.find(b => (!service || b.serviceId === service) && b.model === initial.model)
    if (!chosen) initial.effort = undefined
    initial.model = chosen?.id ?? (same && info ? undefined : bound[0]?.id)
  }
  function capabilities(model?: string): Capabilities {
    const route = provider!.route
    const features: ProviderCapabilities['features'] = ['interrupt']
    if (route.kind !== 'direct' && !exec) features.push('fileInput', 'imageInput')
    const caps: Capabilities = { routeId: provider!.id, route, features }
    if (info && same) {
      if (info?.capabilities.steer && row?.state === 'running') features.push('steer')
      const commands = new Set(info?.capabilities.commands)
      if (info?.capabilities.compact) commands.add('compact')
      caps.commands = [...commands]
    }
    const ids = new Set(catalog.map(m => m.id))
    for (const preset of presets) if (preset.model) ids.add(preset.model)
    if (initial.model) ids.add(initial.model)
    const active = catalog.find(m => m.id === (model ?? initial.model))
    caps.models = bound?.map(b => b.id) ?? [...ids]
    const recorded = model === initial.model ? initial.effort : undefined
    caps.efforts = active?.efforts ?? (recorded ? [recorded] : [])
    if (active && !(info && same && initial.model === model && !recorded)) {
      caps.recommendedEffort = chooseEffort(active.efforts, recorded, active.recommendedEffort)
    }
    caps.profiles = presets.map(p => p.id)
    caps.permissionModes = row?.permissionMode === 'read-only' || row?.permissionMode === 'plan' ? [row.permissionMode] : [...CHAT_APPROVAL_MODES]
    if (route.kind !== 'direct' && (active?.fast || initial.fast != null && model === initial.model)) features.push('fast')
    return caps
  }
  return { presets, preset, initial, capabilities }
}

export function providerOptions(routes: TaskRoute[], { list, health, error: unavailable }: ReturnType<typeof useProviders>) {
  return routes.map(({ id, name, route }) => {
    const endpoint = list?.routes.find(r => r.routeId === id)
    const state = unavailable ? t('检测失败', 'Check failed') :
      endpoint && !endpoint.hasCredential ? t('未配置密钥', 'No key configured') :
      route.kind === 'direct' ? t('直连 API', 'Direct API') :
      providerStatus(health[route.driver], route.kind === 'proxy', list?.providers.find(p => p.driver === route.driver)?.hasCredential)
    return <option value={id} key={id}>{name} · {state}</option>
  })
}

type ContextUsage = { contextUsed?: number | null; contextLimit?: number | null }
function ContextMeter({ usage }: { usage?: ContextUsage }) {
  if (usage?.contextUsed == null || usage.contextUsed < 0 || !usage.contextLimit || usage.contextLimit < 0) return null
  const percent = Math.round(100 * usage.contextUsed / usage.contextLimit)
  const description = t('上下文已用 ', 'Context used ') + percent + '% · ' + usage.contextUsed.toLocaleString() + ' / ' + usage.contextLimit.toLocaleString() + ' tokens'
  return <span tabIndex={0} aria-label={description} className="usage-meter">
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" strokeWidth="2.3">
      <circle cx="8" cy="8" r="6" stroke="var(--clef-line)"/>
      <circle cx="8" cy="8" r="6" stroke="currentColor" pathLength="100" strokeDasharray={Math.min(percent,100) + ' 100'} transform="rotate(-90 8 8)"/>
    </svg><span role="tooltip">{t('背景信息窗口','Context window')}<br/>{percent}% {t('已用','used')}<br/>
      <b>{usage.contextUsed.toLocaleString()} / {usage.contextLimit.toLocaleString()} tokens</b></span></span>
}
type Props = { runningChildren?: number; pane?: boolean; summaryPage?: boolean; usage?: ContextUsage; disconnected?: boolean; row: SessionRow; info?: SessionInfo; open: OpenTask; inAgent?: boolean; sessions?: SessionRow[]; placeholder?: string; toolbar?: ReactNode }

function Editor({ row, runningChildren, pane, summaryPage, usage, disconnected, info, open, setup, sessions, placeholder, toolbar, inAgent }: Props & { setup: TaskSetup }) {
  const id = useId()
  const draft = row.session
  const { delegate, proposal } = useDelegation(sessions)
  const [error, fail] = useState('')
  const [ownership, setOwnership] = useState(info?.ownership)
  const held = ownership?.holder
  useEffect(() => { setOwnership(info?.ownership) }, [info])
  useEffect(() => {
    if (!info?.ownership || disconnected) return
    // A focus check only needs the writer, not execution, usage or attachment roots.
    let disposed = false
    let pending = false
    async function refresh() {
      if (pending || document.hidden) return
      pending = true
      try {
        const data = await api.sessionInfo(row.session)
        if (!disposed) setOwnership(data.ownership)
      } catch { /* Keep the last known holder until the engine responds. */ }
      finally { pending = false }
    }
    window.addEventListener('focus', refresh)
    const interval = held && window.setInterval(refresh, 3000)
    return () => {
      disposed = true
      window.removeEventListener('focus', refresh)
      if (interval) window.clearInterval(interval)
    }
  }, [row.session, info, held, disconnected])
  async function fork() {
    const result = await api.sessionAction({ kind: 'fork', sessionId: row.session })
    if (result.sessionId) open(row.run, result.sessionId)
    else fail(reason(result.reason ?? 'context-unavailable'))
  }
  const store = draftFor(draft)
  const { draft: pending } = useSyncExternalStore(store.subscribe, store.read)
  const [preview, setPreview] = useState<{ id: string; text: string; execution?: Execution; service?:string }>()
  const current = selectedRoute(setup.routes,row.provider)?.id ?? row.provider
  const routeId = pending.configured ? pending.execution?.routeId ?? current : current
  const provider = setup.routes.find(r => r.id === routeId)
  const evidence=useEvidence(provider)
  const catalog = useModelCatalog(provider, !disconnected)
  function select(id: string, handoff?: string) {
    if (preview?.execution) {
      store.edit({execution:preview.execution, handoff, configured:true})
      setPreview(undefined)
      return
    }
    const target = setup.routes.find(p => p.id === id)
    if (!target) return
    const { initial } = taskSettings(target, {}, cachedModels(target), false, info, row)
    if (id !== current && row.permissionMode) {
      initial.permissionMode = row.permissionMode
    }
    store.edit({ execution: initial, handoff, configured: id !== current })
    setPreview(undefined)
  }
  function switchTo(id: string) {
    if (id === routeId) return
    if (id === current) return select(id)
    setPreview({ id, text:summary() })
  }
  function summary() {
    return info?.turns.slice(-2).flatMap(turn => [turn.input, turn.outcome?.summary])
      .filter(Boolean).map(value => value!.replace(/^附件 · .*$/gm, '').trim().slice(0, 240)).join('\n') ?? ''
  }
  function previewModel(next: Execution) {
    const options = selectedModels(provider)
    const service = options?.find(o=>o.id===next.model)
    if (!service) return false
    const previous = options?.find(o=>o.id===pending.execution?.model)?.routeId ?? row.bindingRoute ?? row.provider
    if (previous === service.routeId) return false
    if (service.routeId === (row.bindingRoute ?? row.provider)) {
      store.edit({execution:next, handoff:undefined, configured:true})
      return true
    }
    setPreview({id:routeId,text:pending.handoff??summary(),execution:next,service:service.group})
    return true
  }
  const picker = <Choice label={t('执行端', 'Provider')} value={routeId} change={switchTo}
    choices={setup.routes.map(p => ({id:p.id, label:p.name}))}>{provider?.name ?? routeId}<ChevronDown size={12}/></Choice>
  const directory = row.projectId
  const findFiles = useCallback((_id: string, query: string) => api.taskFiles(directory!, query), [directory])
  const { initial, capabilities } = taskSettings(provider, {}, catalog.models, false, info, row)
  function selectProfile(id: string) {
    const next = id ? taskSettings(provider, { profile: id }, catalog.models, false).initial :
      { ...(pending.configured ? pending.execution! : initial), profile: undefined }
    if (row.permissionMode === 'read-only' || row.permissionMode === 'plan') next.permissionMode = row.permissionMode
    if (!previewModel(next)) store.edit({ execution: next, configured: true })
  }
  async function send(message: Submission) {
    const { command, mode } = message
    const prompt = [message.prompt, ...message.references.map(file => '@' + file)].filter(Boolean).join('\n')
    const attachments = message.attachments.map(a => a.id)
    if (held && !message.handoff) {
      await act({ kind: 'resume', sessionId: row.session, attemptId: row.attempt, mode: 'queue', prompt, attachments })
      return
    }
    if (!message.handoff && message.execution.routeId === current &&
      await delegate(message, setup, current, info?.worktree?.project ?? info?.projectId, async () =>
        ({ runId: row.run, sessionId: row.session, attemptId: row.attempt }))) return
    if (provider?.groups && !message.execution.model) throw new Error(t('请重新选择可用模型。','Select an available model.'))
    if (message.configured) {
      if (!row.taskId) throw new Error(t('会话信息不完整，请重新打开会话。','Reopen this session to refresh its task.'))
      const body = message.handoff ? t('上轮对话摘要','Previous conversation summary') + '\n' + message.handoff + '\n\n' + prompt : prompt
      await act({ kind:'dispatch', sessionId:row.session, taskId:row.taskId, runId:row.run, execution:destination(provider,message.execution),
        prompt:body, attachments }, { operationId:message.operationId })
      return
    }
    if (command && !attachments.length && !message.references.length && mode === 'send') {
      const sessionId = row.session
      await act(command === 'compact' ? { kind: 'compact', sessionId } :
        { kind: 'sessionCommand', sessionId, command, args: prompt.trim().slice(command.length + 1).trim() })
    } else {
      await act({ kind: 'resume', sessionId: row.session, attemptId: row.attempt, prompt, attachments,
        mode: mode === 'send' ? undefined : mode })
    }
  }
  const queued = info?.turns.find(t => t.turnId === row?.turnId && t.status === 'queued')
  const owner = row.workspaceOwner
  const queue = [...(queued ? [{ operationId: queued.turnId, prompt: queued.input }] : []),
    ...info?.queue.map(m => ({ operationId: m.messageId, prompt: m.prompt })) ?? []]
  const blocked = queued && sessions?.filter(s => s.run === row.run && !s.reused && s.taskId &&
    row.dependsOn?.includes(s.taskId) && ['failed', 'unknown', 'stopped'].includes(s.state))
  const receipts = summaryPage ? [] : sessions?.filter(s => !s.reused && s.parentSessionId === row.session && s.run === row.run && (s.pending || ['completed','failed','stopped','unknown'].includes(s.state))) ?? []
  const busy = !!row && ['queued', 'running', 'starting', 'waiting', 'responding'].includes(row.state)
  const options = selectedModels(provider)
  const selected = pending.configured ? pending.execution : initial
  const choice = options?.find(o => o.id === selected?.model)
  const pause = routeId === current && (!choice || choice.routeId === (row.bindingRoute ?? row.provider)) ? row.quotaPause : undefined
  const pauseRef = useRef<HTMLDivElement>(null)
  const now = useVisibleClock(pauseRef, !!pause?.resetsAt)
  const waiting = pause?.resetsAt != null && now < pause.resetsAt
  const queueAction = (action: 'auto' | 'manual' | 'resume') => void act({kind:'quotaQueue', sessionId:row.session, action}).catch(e => fail(String(e)))
  return <><div className="task-editor">
    {error && <p role="alert">{error}</p>}
    {!!receipts.length && <div className="child-receipts">
      {receipts.map(s => <ChildResult key={s.session} row={s} open={open}/>)}
    </div>}
    {proposal}
    {pause && <div className="task-controls" role="status" ref={pauseRef}>
      <strong>{row.provider} · {waiting ? t('额度用完，新消息将排队','Quota exhausted. New messages will queue.') :
        pause.resetsAt ? t('已到恢复时间，发送消息即可继续','Reset time reached. Send a message to resume.') :
          t('额度用完，恢复时间未知，发送消息可重试','Quota exhausted. Reset time unknown. Send a message to retry.')}</strong>
      {waiting && <span>{quotaRecovery(pause.resetsAt!, now)}</span>}
      {waiting && <label><input type="checkbox" checked={pause.auto}
        onChange={e => queueAction(e.target.checked ? 'auto':'manual')}/>{t('到点自动继续','Resume automatically at reset')}</label>}
      <button onClick={() => queueAction('resume')}>{t('继续队列','Resume queue')}</button>
      {setup.routes.length > 1 && <span className="flex">{t('切换执行端','Switch provider')}{picker}</span>}
    </div>}
    {blocked?.map(dep => <div className="proposal" key={dep.attempt}>
      <strong>{t('受阻 · 前置任务未完成', 'Blocked by an unfinished task')} · {dep.title}</strong>
      <button onClick={() => open(dep.run, dep.session)}>{t('查看前置任务', 'Open dependency')}</button>
      <button onClick={() => void act({ kind: 'retry', attemptId: dep.attempt }).catch(e => fail(String(e)))}>{t('重试前置任务', 'Retry dependency')}</button>
      <details><summary>{t('跳过或取消…', 'Skip or cancel…')}</summary>
        <p>{t('跳过后，本轮可能在没有前置结果的情况下开始。','This turn may start without the dependency result.')}</p>
        <button onClick={() => void act({ kind: 'skipDependency', attemptId: row.attempt, turnId: row.turnId,
          dependencyAttemptId: dep.attempt }).catch(e => fail(String(e)))}>{t('仅本轮跳过此依赖', 'Skip for this turn')}</button>
        <button onClick={() => void act({ kind: 'queueRemove', sessionId: row.session, messageId: row.turnId }).catch(e => fail(String(e)))}>
          {t('取消排队任务', 'Cancel queued task')}</button>
      </details>
    </div>)}
    {held && <div className="task-controls" role="status">
      <span>{ownershipText(ownership)}</span>
      <span>{queued ? t('已排队，释放后自动发送', 'Queued until release') : t('可只读查看或排队发送', 'View or queue a message')}</span>
      {ownership.fork && <button onClick={fork}>{t('分叉成新会话', 'Fork session')}</button>}
    </div>}
    {queued && info && !held && (owner || info.projectId && !info.worktree) && <div className="task-controls">
      {owner && <>
        <span>{t('已排队 · 在等：', 'Queued · Waiting for ')}{owner.title}（{sessionStateLabel(owner)}）</span>
        <span>{owner.provider}{owner.startedAt !== undefined && ' · ' + new Date(owner.startedAt).toLocaleTimeString() + t(' 开始', ' start')}</span>
        <button onClick={() => open(owner.run, owner.session)}>{t('跳转到占用会话', 'Open session')}</button>
        <button onClick={() => void act({ kind: 'stop', target: { sessionId: owner.session } }).catch(e => fail(String(e)))}>
          {t('停止它', 'Stop it')}</button>
      </>}
      {info.projectId && !info.worktree && <button onClick={() => void act({ kind: 'isolate', sessionId: info.sessionId, attemptId: info.attemptId }).catch(e => fail(String(e)))}>
        {t('转为独立工作树', 'Move to a separate worktree')}</button>}
    </div>}
    {preview && <dialog className="switch-preview" ref={node => { if (node && !node.open) node.showModal() }} onCancel={() => setPreview(undefined)}>
      <header><b>{t('切换到 ', 'Switch to ')}{preview.service ?? setup.routes.find(p => p.id === preview.id)?.name}</b>
        <button aria-label={t('关闭','Close')} onClick={() => setPreview(undefined)}><X size={18}/></button></header>
      <p>{t('原对话保留在这里。新执行端只会收到下一条消息和你选择附上的摘要。','This chat stays here. Only your next message and the summary you choose to attach will be sent.')}</p>
      <label>{t('对话摘要','Conversation summary')}
        <textarea rows={6} value={preview.text} onChange={e => setPreview({...preview, text:e.target.value})}/></label>
      <footer><button onClick={() => setPreview(undefined)}>{t('取消','Cancel')}</button><span className="stretch"/>
        <button onClick={() => select(preview.id)}>{t('仅发新消息','New message only')}</button>
        <button disabled={!preview.text.trim()} onClick={() => select(preview.id, preview.text.trim())}>{t('附上摘要','Attach summary')}</button>
      </footer>
    </dialog>}
    {pending.handoff && <div className="pending-summary">
      <button onClick={() => setPreview({id:routeId, text:pending.handoff!, execution:pending.execution})}>{t('已附上对话摘要 · 编辑','Summary attached · Edit')}</button>
      <button aria-label={t('移除摘要','Remove summary')} onClick={() => store.edit({handoff:undefined})}><X size={13}/></button>
    </div>}
    {!provider && <p role="alert">{picker}{t('执行端不可用，请选择已启用的执行端。', 'Provider unavailable. Choose an enabled provider.')}</p>}
    {provider && <Composer evidence={evidence} compact={pane} modelCatalog={catalog.status} sessions={sessions} previewModel={previewModel} modelOptions={options} hint={text => delegationHint(setup.routes, text, current)} continuation beforeModel={pause && setup.routes.length > 1 ? undefined : picker}
      profiles={provider.presets} onProfile={selectProfile}
      placeholder={held ? t('输入消息，释放后自动发送', 'Queue a message') : pane ? t('输入 / 以使用命令', 'Type / for commands') : placeholder ?? (inAgent ? t('向「' + row.title + '」追加指令…', 'Send instructions to “' + row.title + '”…') : undefined)}
      toolbar={toolbar ?? ( <span className="task-info">
        <button popoverTarget={id + '-workspace'}><GitBranch/><span className="clip">{(row.projectRoot ?? row.projectId).includes('/scratch/') ? t('临时工作区','Temporary') : (row.projectRoot ?? row.projectId).split('/').at(-1)}</span><ChevronDown/></button>
        <span id={id + '-workspace'} popover="auto">{[info?.projectId, row.branch, info?.workspaceId === info?.projectId ?
          undefined : info?.workspaceId].filter(Boolean).join(' · ')}
          <button onClick={() => void perform({ kind: 'file.reveal', sessionId: row.session, turnId: row.turnId, path: '.' })
            .catch(e => fail(String(e)))}>{t('在访达中显示', 'Show in Finder')}</button></span>
        <ContextMeter usage={usage}/>
      </span>)} sessionId={draft} disconnected={disconnected} busy={!disconnected && (busy || !!held)} execution={initial}
      targets={setup.routes} capabilities={capabilities}
      onDictate={api.dictate} onUpload={upload} preview={api.previewAttachment} findFiles={directory ? findFiles : undefined} onSubmit={send}
      queue={queue} onQueueChange={async change => {
        const ids = { sessionId: row!.session, messageId: change.operationId }
        await act({ ...ids, kind: change.action === 'sendNow' ? 'queueSendNow' : 'queueRemove' })
      }}
      runningChildren={runningChildren ?? sessions?.filter(s => !s.reused && s.parentSessionId === row.session && s.state === 'running').length}
      onStop={held || (pane && status(row.state) === 'running') ? undefined : sessionId => void act({ kind: 'stop', target: { sessionId } }).catch(e => fail(String(e)))}/>}
  </div>
  {pane && <PaneModel provider={choice?.group ?? provider?.name ?? row.provider}
    model={choice?.model ?? (options ? undefined : selected?.model) ?? row.model}/>}</>
}

export function Reply(props: Props) {
  const { setup, error } = useSetup(props.disconnected)
  const fallback = props.pane && <PaneModel provider={props.row.provider} model={props.row.model}/>
  if (error) return <><p role="alert">{error}</p>{fallback}</>
  if (!setup || !props.info) return fallback
  if (props.info.status === 'archived') return <p className="handled">{t('会话已归档', 'Session archived')}</p>
  return <Suspense><Editor key={props.row.session} {...props} setup={setup}/></Suspense>
}
