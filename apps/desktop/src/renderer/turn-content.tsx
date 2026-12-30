import { useOverviewExtension } from './extension-slots'
import { ChecklistCard } from './checklist'
import { operationLabel, Process, type Action, type Part } from './process'
import { memo, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react'
import { DecisionHistory, approved } from './decision'
import type { PaneProgress } from './home/pane'
import { reminderId, type Decision } from '@clef/contracts'
import { QuickReply, latestQuestion } from './quick-reply'
import type { MessageBlock, SessionTurn, TurnChanges } from '@clef/contracts'
import { PromptActions, UserPrompt } from './prompt'
import { draftFor, Layers, MessageBlocks, patchRows, Usage } from '@clef/desktop-ui'
import { Gallery } from '@clef/desktop-ui/messages'
import { Command, Time, TurnDiff } from './turn-cards'
import { fileResolver, turnFile } from './turn-files'
import { admin, perform, useTask } from './actions'
import type { TurnAction } from './diff'
import { act, type OpenTask } from './task'
import { t } from './language'
import { activityLabel } from './model'
import { blockKey, sections } from '@clef/desktop-ui/blocks'
import { claudeUpdatePrefix, isOperation, replyImageLinks, displayedRequest, currentProgress, stepTitle, failureAction, type Route, type CommandOutput, type SessionRow, type TaskInfo, type TurnActivity } from '../ports'

const locale = () => document.documentElement.lang === 'en' ? 'en' : 'zh-CN'

export function FailureActions({ row, turn, detail, open, navigate }: {
  navigate?(route: Route): void
  row: SessionRow; turn: SessionTurn; detail: TaskInfo; open: OpenTask
}) {
  const { turnId, sessionId } = turn
  const entry = detail.info.turns.find(item => item.turnId === turnId)!
  const { busy, run, message } = useTask()
  const {entry:overview,enabled}=useOverviewExtension()
  const failed = ['failed', 'unknown'].includes(turn.progress.at(-1)!)
  function retry(resume = false) {
    return run(async () => {
      const result = await window.clef.taskAction(resume ? { kind: 'resume', attemptId: row.attempt, sessionId, prompt: '继续' } : turnId === row.turnId
        ? { kind: 'retry', attemptId: row.attempt }
        : { kind: 'resume', attemptId: row.attempt, sessionId, prompt: entry.input })
      if (result.status !== 'accepted') return result.status === 'rejected' ? result.reason : t('结果待核对', 'Result unknown')
      if (result.sessionId) open(row.run, result.sessionId)
      return t('已重新发送', 'Resent')
    })
  }
  function restoreDraft() {
    const store = draftFor(sessionId)
    store.edit({ prompt: [store.read().draft.prompt, entry.input].filter(Boolean).join('\n') })
    document.querySelector<HTMLTextAreaElement>('.live .du-entry textarea')?.focus()
  }
  if (!failed || !entry.input) return null
  const action = failureAction(turn.result ?? row.failure ?? '')
  const reset = detail.usage?.quotas.find(q => q.routeId === (row.bindingRoute ?? row.provider) && !q.stale && q.resetsAt)?.resetsAt
  const primary = action === 'network' && navigate ? <button onClick={() => navigate({ panel: 'settings', settingsPage: 'providers', settingsTarget: 'claude/network' })}>
      {t('打开网络设置', 'Open network settings')}</button>
    : action === 'quota' && navigate && enabled && overview ? <button onClick={() => navigate({ panel: 'settings', settingsPage: overview.manifest.id })}>{t('查看额度', 'View quotas')}</button>
    : action === 'agy' || action === 'claude' ? <button disabled={busy} onClick={() => run(async () => {
        await admin({ kind: 'login', driver: action }, 'ok')
        return t('请在终端完成登录', 'Finish signing in from Terminal')
      })}>{t('去登录', 'Sign in')}</button>
    : action === 'continue' ? <button disabled={busy} onClick={() => retry(true)}>{t('继续', 'Continue')}</button>
    : action === 'model' ? <button onClick={event => {
        const picker = event.currentTarget.closest('.live')?.querySelector<HTMLButtonElement>('.model-trigger, .cf-choice[aria-label="' + t('模型', 'Model') + '"]')
        picker?.focus()
        picker?.click()
      }}>{t('更换模型', 'Change model')}</button> : null
  return <>
    {primary}
    <button disabled={busy} onClick={() => retry()}>{t('重试', 'Retry')}</button>
    {action === 'quota' && reset && <small>{t('恢复时间 ', 'Resets ') + new Date(reset).toLocaleString(locale())}</small>}
    <button onClick={restoreDraft}>{t('放回输入框', 'Return to composer')}</button>
    {message && <output>{message}</output>}
  </>
}

export const TurnContent = memo(function TurnContent({ currentActivity, pending, records, onProgress, targeted, stepId, onLink, master, handoff, agentId, row, turn, messages, outputs, detail, visible, open, inspect, onAgent, onFiles, running, dispatch }: {
  currentActivity?:TurnActivity; pending: boolean; records?: Decision[]; onProgress?(progress: PaneProgress): void
  targeted?: boolean; stepId?:string; onLink(href: string): void; master?: string; handoff?: (activity?: TurnActivity) => ReactNode; compact: boolean
  outputs: Map<string, CommandOutput | undefined>; onAgent?(id: string): void
  running?:boolean; dispatch?:ReactNode; onFiles?(files: TurnChanges['files']): void; agentId?: string; open?: OpenTask; inspect?(action: TurnAction): void
  row: SessionRow; turn: SessionTurn; messages: MessageBlock[]; visible: boolean
  detail?: Pick<TaskInfo,'usage'|'checkoutRoot'> & { info: Pick<TaskInfo['info'],'turns'|'status'|'workspaceId'> }
}) {
  const { turnId, sessionId } = turn
  const [archive, update] = useState<TurnActivity>()
  const entry = detail?.info.turns.find(t => t.turnId === turnId)
  const preview = useMemo(() => (ref: string, original: boolean) => window.clef.previewAttachment(ref, original, undefined, sessionId, turnId), [sessionId, turnId])
  const {text:cleanUserText, attachments} = displayedRequest(entry?.input ?? '', row.title)
  const data = detail?.usage?.turns.find(t => t.turnId === turnId)
  const quota = detail?.usage?.quotas.find(q => q.routeId === (row.bindingRoute ?? row.provider) && !q.stale)
  const watch = !!entry && visible && entry.status !== 'queued' && entry.status !== 'starting'
  const live = !!entry && ['running', 'waiting', 'responding'].includes(entry.status)
  useEffect(() => {
    if (!watch || live) return
    // Let the text paint first. Fast navigation cancels the archive read.
    let cancel: (() => void) | undefined
    const id = window.requestIdleCallback(() => { cancel = window.clef.turnActivity(turnId, false, update) }, { timeout: 350 })
    return () => { window.cancelIdleCallback(id); cancel?.() }
  }, [watch, live, turnId, turn.changes?.diffRef, entry?.outcome?.summary])
  const activity = live ? currentActivity : archive ?? currentActivity
  const steps = activity?.steps ?? []
  const liveFiles = useMemo(() => {
    if (!activity || turn.changes) return []
    const changes = activity.steps.flatMap(step => step.status === 'success' ? step.changes ?? [] : [])
    const hunks = changes.filter(file => file.diff && /@@|^rename (from|to) |^Binary files |^GIT binary patch|^(new|deleted) file mode /m.test(file.diff))
    return Array.from(Map.groupBy(hunks, file => file.path), ([path, edits]) => {
      const diff = edits.map(edit => edit.diff).join('\n')
      const { added, removed } = patchRows(diff, false)
      const binary = /^(Binary files |GIT binary patch)/m.test(diff)
      const from = /^rename from (.+)$/m.exec(diff)?.[1]
      return { path, diff, from, additions: binary ? null : added, deletions: binary ? null : removed }
    })
  }, [activity, turn.changes])
  useEffect(() => { if (liveFiles.length) onFiles?.(liveFiles) }, [liveFiles, onFiles])
  const files = turn.changes?.files ?? liveFiles
  const workspace = detail?.info.workspaceId ?? row.projectId
  const root = turn.changes ? detail?.checkoutRoot ?? workspace : workspace
  const resolveFile = useMemo(() => fileResolver(workspace, root, files, activity?.images), [workspace, root, files, activity?.images])
  const reveal = useTask()
  const remaining = new Map(outputs)
  const historyCards = new Map<string, ReactNode>()
  const blocks: MessageBlock[] = []
  const order = new Map(activity?.messages.map(m => [m.id, m.index]))
  const replies = Map.groupBy(messages, m => order.get(m.messageId) ?? steps.length)
  const commands = new Map<string, Action>()
  const diff = open && !live && (inspect || row.turnId === turnId) && files.length > 0 && <TurnDiff onLink={onLink} key={turn.changes?.diffRef} turn={turn} visible={visible}
    expanded={false} files={files} workspace={workspace} root={root} verification={activity?.verification}
    review={inspect && turn.changes ? () => inspect({ kind: 'diff', turn, restored: entry?.restored }) : undefined}
    undo={inspect && entry?.canUndo && turn.changes ? () => inspect({ kind: 'undo', turn }) : undefined}/>
  const plan = activity?.plan?.steps.length ? activity.plan : undefined
  const images = activity?.images.map(image=>({...image,src:'',
    thumbnail:()=>window.clef.activityImage(turnId,image.artifactId,false),
    original:()=>window.clef.activityImage(turnId,image.artifactId,true)})) ?? []
  for (const [i, step] of steps.entries()) {
    blocks.push(...replies.get(i) ?? [])
    const id = JSON.stringify([turnId, step.id])
    const output = outputs.get(id)
    remaining.delete(id)
    if (step.category === 'internal') continue
    const status = !live && step.status === 'running' ? 'stopped' : step.status
    const title = stepTitle(step,t)
    const block: MessageBlock = { turnId, sessionId, kind: step.category === 'planText' ? 'text' : 'tool',
      messageId: 'activity', blockId: step.id, text: title, version: 1, mode: status === 'running' ? 'replace' : 'final' }
    blocks.push(block)
    if (block.kind === 'text') continue
    const category = step.kind !== 'tool' ? step.kind : step.changes?.length ? 'edit' : step.category
    commands.set(blockKey(block), {
      target:step.id === stepId, category, name:step.tool ?? title, value:step.query || title, command:step.command,
      paths:step.paths ?? step.changes?.map(f=>f.path),
      images:images.filter(image=>image.stepId === step.id),
      open:step.kind === 'agent' && onAgent ? ()=>onAgent(step.id) : undefined,
      status, error:step.error, exitCode:step.exitCode, startedAt:step.startedAt, output:output ? undefined : step.output,
      ms:step.durationMs ?? (step.startedAt != null && step.endedAt != null ? step.endedAt-step.startedAt : undefined),
      card:<>{outputs.has(id) && <Command output={output} load={()=>window.clef.readOutput(sessionId,id)} visible={visible}/>}
        {step.changes?.map(f=><pre key={f.path}>{f.path}{f.diff && '\n'+f.diff}</pre>)}</>
    })
  }
  const current = [...commands.values()].findLast(c => c.status === 'running' && isOperation(c.category))
  const operation = current && operationLabel(current)
  blocks.push(...replies.get(steps.length) ?? [])
  for (const [id, output] of remaining) {
    const block: MessageBlock = { turnId, sessionId, kind: 'tool', messageId: 'output', blockId: id, text: t('终端输出','Terminal output'), version: 1, mode: 'final' }
    commands.set(blockKey(block), { name: 'command', value: block.text, status: 'success',
      card:<Command output={output} load={()=>window.clef.readOutput(sessionId,id)} visible={visible}/> })
    blocks.push(block)
  }
  const count = commands.size
  const changed = turn.changes?.files.length ?? (new Set(steps.flatMap(s => s.status === 'success' ? s.changes?.map(f => f.path) ?? [] : [])).size || undefined)
  const latest = messages.findLast(m => m.kind === 'text' && m.text.trim())
  const text = !onProgress ? '' : plan && live ? operation || (row.activity ? activityLabel(row) : t('思考中','Thinking')) :
    currentProgress(activity, latest?.text, row.activity, locale() === 'en')
  useEffect(() => {
    onProgress?.({turnId, text, count, files: changed})
  }, [onProgress, turnId, text, count, changed])
  if (records?.length) {
    const byStep = new Map(blocks.filter(b => b.messageId === 'activity').map(b => [b.blockId,commands.get(blockKey(b))]))
    const times = new Map(steps.map(s => [s.id, s.startedAt]))
    const sent = new Map(activity?.messages.map(m => [m.id, m.at]))
    const history: {index: number, items: Decision[]}[] = []
    for (const d of records.toSorted((a,b) => a.requestedAt - b.requestedAt)) {
      const match = d.stepId && byStep.get(d.stepId)
      if (match && approved(d)) {
        (match.approvals ??= []).push(d)
        continue
      }
      const next = blocks.findIndex(b => ((b.messageId === 'activity' ? times.get(b.blockId) : sent.get(b.messageId)) ?? 0) > d.requestedAt)
      const index = next < 0 ? blocks.length : next
      const last = history.at(-1)
      if (last?.index === index && approved(last.items[0]) && approved(d)) last.items.push(d)
      else history.push({index, items:[d]})
    }
    for (const {index, items} of history.reverse()) {
      const block: MessageBlock = { turnId, sessionId, kind:'tool', messageId:'decision', blockId:reminderId(items[0]), text:'', version:1, mode:'final' }
      historyCards.set(blockKey(block), <DecisionHistory items={items}/>)
      blocks.splice(index, 0, block)
    }
  }
  const questions = new Map(activity?.messages.filter(m => m.questions?.length).map(m => [m.id, m.questions!]))
  const enabled = visible && !!entry && detail?.info.status !== 'archived' && row.session === sessionId &&
    !agentId && row.origin !== 'provider'
  function repliesFor(id: string, body: string) {
    return questions.get(id)?.map((question, index) =>
      <QuickReply key={JSON.stringify([turnId, id, index])} question={question} row={row} enabled={enabled && row.turnId === turnId &&
        !!activity && latestQuestion(activity, id, entry?.steers) && (!latest || latest.messageId === id)}
        live={row.state === 'running' || (live && row.turnId === turnId)} body={body}/>)
  }
  const content = sections(blocks)
  const output = images.filter(image => !image.stepId)
  const local = new Map(output.flatMap(image => image.localPath ? [[image.localPath, image] as const] : []))
  const inline = new Map<string, number>()
  const previews: typeof images = []
  const used = new Set<string>()
  if (local.size) for (const block of content) {
    if (block.kind !== 'text') continue
    for (const [href, path] of replyImageLinks(block.text)) {
      const relative = turnFile(workspace, path).relative
      const image = relative && local.get(relative)
      if (!image || inline.has(href)) continue
      inline.set(href, previews.length)
      previews.push(image)
      used.add(image.artifactId)
    }
  }
  const renderImage = (href: string) => {
    const index = inline.get(href)
    if (index != null) return <Gallery inline={index} images={previews} locale={locale()}/>
  }
  const parts: Part[] = []
  for (const block of content) {
    const key = blockKey(block)
    const command = commands.get(key)
    if (command) parts.push(command)
    else if (block.kind === 'text') parts.push({text:block.text,progress:block.messageId.startsWith(claudeUpdatePrefix),body:
      <MessageBlocks onLink={onLink} locale={locale()} blocks={[block]} resolveFile={resolveFile} renderImage={renderImage}
        afterText={b=><><PromptActions reply text={b.text}/>{repliesFor(b.messageId,b.text)}</>}/>})
    else if (block.kind === 'reasoningSummary' || block.kind === 'plan') parts.push({
      category:block.kind === 'plan'?'plan':'thinking',name:block.kind,value:block.text,status:'success'})
    else if (historyCards.has(key)) parts.push({body:historyCards.get(key)})
  }
  const fileActions = {
    onOpenFile:(path:string)=>onLink(turnFile(workspace,path).href),
    onRevealFile:open && ((path:string)=>reveal.run(async()=>{await perform({kind:'file.reveal',sessionId,turnId,path})}))
  }
  const results = output.filter(image => !used.has(image.artifactId))
  const asking = [...questions.keys()].some(id=>activity && latestQuestion(activity,id,entry?.steers))
  const completed = turn.progress.at(-1) === 'completed' && !live && turn.result !== 'review' && entry?.status !== 'interrupted' &&
    !pending && !asking
  const status = running && !pending && !asking ? {
    label:operation || (row.activity || row.stalled ? activityLabel(row) : undefined), start:turn.startedAt ?? row.startedAt
  } : undefined
  const after = <>
    {!!results.length && <MessageBlocks blocks={[]} images={results} locale={locale()}
      {...fileActions}/>}
    {reveal.message && <output>{reveal.message}</output>}
    {[...questions.keys()].filter(id => !messages.some(b => b.kind === 'text' && b.messageId === id))
      .map(id => repliesFor(id, turn.result ?? ''))}
  </>
  const cost = (amount?: number | null) => amount != null ? '$' + amount.toFixed(4) : undefined
  return <>
    {master && entry?.input && <small className="flex dispatch-origin"><Layers size={15}/>{t('来自主会话', 'From master session')} · {master}
      {row.turnId === turnId && <Time at={row.startedAt}/>}
    </small>}
    {entry?.input && <UserPrompt onLink={onLink} text={cleanUserText} actions {...{ attachments, preview, resolveFile }}
      rewind={inspect && detail && detail.info.status !== 'archived'
        ? () => inspect({ kind: 'rewind', turn, prompt: cleanUserText }) : undefined}/>}
    {entry?.steers?.map(m => <UserPrompt onLink={onLink} key={m.messageId} prefix={t('插话', 'Steer') + ' · '} text={m.prompt} resolveFile={resolveFile}/>)}
    <div className={'turn-response' + (!messages.length && steps.length && live ? ' tools-only' : '')}>
      <Suspense>
        {inspect && data && <Usage locale={locale()} usage={data.updatedAt == null ? undefined : { source: data.source, updatedAt: data.updatedAt,
        input: data.input ?? undefined, output: data.output ?? undefined, cacheRead: data.cacheRead ?? undefined,
        cacheWrite: data.cacheWrite ?? undefined }}
        context={data.contextUsed != null && data.contextLimit != null ? { used: data.contextUsed, limit: data.contextLimit } : undefined}
        quota={quota?.usedPercent != null ? { remaining: (100 - quota.usedPercent) + '%', resetAt: quota.resetsAt ?? undefined } : undefined}
        estimate={cost(data.estimatedUsd)} billed={cost(data.billedUsd)}/>}
        <Process running={status} tail={running && <>{after}{dispatch}{plan && <ChecklistCard plan={plan}/>}</>}
          plan={live ? undefined : plan} answer={!!latest && !!turn.result} files={fileActions} parts={parts} completed={completed} ms={data?.durationMs ?? (turn.startedAt != null && turn.providerEndedAt != null ? turn.providerEndedAt - turn.startedAt : undefined)} reveal={targeted || !!agentId}/>
        {!running && after}
      </Suspense>
      {open && !!turn.fileConflicts?.length && <div role="status" className="task-controls">
        {turn.fileConflicts.map(c => <span key={c.turnId + c.path} className="amber">
          {c.path} {t('同时被', 'was also modified by')} {c.title} {t('修改', '')}{' '}
          <button onClick={() => open(c.runId, c.sessionId)}>{t('跳转到会话', 'Open session')}</button>
        </span>)}
        {row.turnId === turnId && !row.branch && <>
          <button disabled={reveal.busy} onClick={() => reveal.run(async () => {
            try { await act({ kind: 'isolate', sessionId, attemptId: turn.attemptId, turnId }) }
            catch (error) { return String(error) }
          })}>{t('转为独立工作树', 'Move to a separate worktree')}</button>
          <small>{t('将在新工作树中重新执行本轮请求，原目录已写入的内容保留。', 'Reruns this request in a new worktree. Existing writes remain in the original checkout.')}</small>
        </>}
      </div>}
      {diff}
      {turn.checkpoint === 'failed' && turn.checkpointError && <details>
        <summary>{t('检查点记录', 'Checkpoint history')}</summary>
        <small>{turn.checkpointError === '检查点超过 7 天，已清理'
          ? t('检查点超过 7 天，已清理。无法撤销或对比改动。', 'This checkpoint was over 7 days old and was removed. Undo and comparison are unavailable.')
          : turn.checkpointError === '检查点已按容量策略清理'
            ? t('检查点已按容量策略清理。无法撤销或对比改动。', 'This checkpoint was removed to free up space. Undo and comparison are unavailable.')
            : <>{t('检查点生成失败', 'Checkpoint failed')} · {turn.checkpointError}</>}</small>
        {open && entry?.canRetryCheckpoint && <button disabled={reveal.busy} onClick={() => reveal.run(async () => {
          const result = await window.clef.taskAction({ kind: 'retryCheckpoint', sessionId, turnId })
          if (result.status === 'rejected') return result.reason
        })}>{t('重新生成检查点', 'Regenerate checkpoint')}</button>}
      </details>}
      {handoff?.(activity)}
    </div>
  </>
}, (a, b) => a.row.turnId !== a.turn.turnId && a.turn === b.turn && a.pending === b.pending && a.records === b.records && a.detail === b.detail &&
  a.visible === b.visible && a.targeted === b.targeted && a.stepId === b.stepId && a.messages.length === b.messages.length &&
  a.messages.every((m,i) => m === b.messages[i]) && a.outputs.size === b.outputs.size &&
  [...a.outputs].every(([key, value]) => b.outputs.get(key) === value))
