import { shellBody } from '../ports'
import { Suspense, useLayoutEffect, useRef, useEffect, useMemo, useState, type ReactNode } from 'react'
import { QuickReply } from './quick-reply'
import type { MessageBlock, SessionTurn, TurnChanges } from '@clef/contracts'
import { UserPrompt } from './prompt'
import { draftFor, Layers, MessageBlocks, patchRows, SquareTerminal, Usage, type ToolDetail } from '@clef/desktop-ui'
import { Agents, Command, Time, TurnDiff } from './turn-cards'
import { fileResolver, turnFile } from './turn-files'
import { admin, perform, useTask } from './actions'
import type { TurnAction } from './diff'
import { act, type OpenTask } from './task'
import { t } from './language'
import { displayedRequest } from './delegation'
import { blockKey } from '@clef/desktop-ui/blocks'
import { retryLabel } from './model'
import { failureAction, type Route, type CommandOutput, type SessionRow, type TaskInfo, type TurnActivity } from '../ports'

const locale = () => document.documentElement.lang === 'en' ? 'en' : 'zh-CN'

export function FailureActions({ row, turn, detail, open, navigate }: {
  navigate?(route: Route): void
  row: SessionRow; turn: SessionTurn; detail: TaskInfo; open: OpenTask
}) {
  const { turnId, sessionId } = turn
  const entry = detail.info.turns.find(item => item.turnId === turnId)!
  const { busy, run, message } = useTask()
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
  const primary = action === 'network' && navigate ? <button onClick={() => navigate({ panel: 'settings', settingsPage: 'providers', claudeNetwork: true })}>
      {t('打开网络设置', 'Open network settings')}</button>
    : action === 'quota' && navigate ? <button onClick={() => navigate({ panel: 'settings', settingsPage: 'usage' })}>{t('查看额度', 'View quotas')}</button>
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

export function actionKind(title: string, command?: string) {
  const body = shellBody(command ?? title).replace(/[ \t]+/g, ' ')
  const parts = body.split(/&&|\|\||[;\n|]/).map(s => s.trim().replace(/^(?:\w+=\S+\s+)*(?:\S*\/)?/, ''))
  if (parts.some(s => /^(?:sudo|rm|(?:npm|pnpm|yarn|bun|cargo|dotnet|deno|uv) publish|gh (?:\S+ )?(?:create|merge|close))\b/.test(s) ||
    /^git\s+(?:(?:-C\s+\S+|--\S+)\s+)*(?:commit\b|push\b|clean\b|rebase\b|reset\b.*--hard\b|branch\b.*\s(?:-[dD]|--delete)\b)/.test(s))) return 'separate'
  if (parts.every(s => /^(?:read_file|read|glob|grep|search_web|websearch|webfetch|rg|ls|cat|head|tail|find|pwd|wc|sed -n|git (?:status|diff|log|show))\b/i.test(s))) return 'read'
  return command ? 'command' : 'other'
}

type Action = { card: ReactNode; kind: ReturnType<typeof actionKind>; failed: boolean }
function Actions({ cards }: { cards: Action[] }) {
  const [open, set] = useState(false)
  const group = useRef<HTMLDetailsElement>(null)
  const [jump, request] = useState(0)
  useLayoutEffect(() => {
    if (!jump) return
    const last = [...group.current!.querySelectorAll<HTMLDetailsElement>('.du-step.failed details')].at(-1)!
    last.open = true
    last.querySelector('summary')!.focus({ preventScroll: true })
    last.querySelector('summary')!.scrollIntoView({ block: 'center' })
  }, [jump])
  const failed = cards.filter(card => card.failed).length
  const labels = { read: t('查看', 'View'), command: t('命令', 'Commands'), other: t('其他', 'Other') }
  const summary = Object.entries(labels).flatMap(([kind, label]) => {
    const count = cards.filter(card => card.kind === kind).length
    return count ? [label + ' ' + count] : []
  }).join(' · ')
  return <details className="chat-actions" ref={group} onToggle={e => set(e.currentTarget.open)}>
    <summary><SquareTerminal size={15}/>{summary}
      {failed > 0 && <button className="failed" onClick={event => {
        event.preventDefault()
        group.current!.open = true
        set(true)
        request(value => value + 1)
      }}>{failed} {t('项失败', 'failed')}</button>}</summary>
    {open && cards.map(({ card }, index) => <div key={index}>{card}</div>)}
  </details>
}

export function TurnContent({ onLink, master, handoff, agentId, row, turn, messages, outputs, detail, visible, open, inspect, onExpand, onFiles }: {
  onLink(href: string): void; master?: string; handoff?: (activity?: TurnActivity) => ReactNode; compact: boolean
  outputs: Map<string, CommandOutput | undefined>; onExpand?(open: boolean): void
  onFiles?(files: TurnChanges['files']): void; agentId?: string; open: OpenTask; inspect?(action: TurnAction): void
  row: SessionRow; turn: SessionTurn; messages: MessageBlock[]; detail?: TaskInfo; visible: boolean
}) {
  const { turnId, sessionId } = turn
  const [activity, update] = useState<TurnActivity>()
  const entry = detail?.info.turns.find(t => t.turnId === turnId)
  const preview = useMemo(() => (ref: string, original: boolean) => window.clef.previewAttachment(ref, original, undefined, sessionId, turnId), [sessionId, turnId])
  const input = displayedRequest(entry?.input ?? '', row.title).split('\n')
  const attachments = []
  while (input.length) {
    const match = /^附件 · \/.+\/attachments\/([a-f\d-]{36}\/([^/]+))$/i.exec(input.at(-1)!)
    if (!match) break
    attachments.unshift({ id: match[1], name: match[2], image: /\.(png|jpe?g|gif|webp)$/i.test(match[2]) })
    input.pop()
  }
  const cleanUserText = input.join('\n')
  const data = detail?.usage?.turns.find(t => t.turnId === turnId)
  const quota = detail?.usage?.quotas.find(q => q.routeId === (row.bindingRoute ?? row.provider) && !q.stale)
  const watch = !!entry && visible && entry.status !== 'queued' && entry.status !== 'starting'
  const live = !!entry && ['running', 'waiting', 'responding'].includes(entry.status)
  useEffect(() => {
    if (!watch) return
    if (live) return window.clef.turnActivity(turnId, true, update)
    // Let the text paint first. Fast navigation cancels the archive read.
    let cancel: (() => void) | undefined
    const id = window.requestIdleCallback(() => { cancel = window.clef.turnActivity(turnId, false, update) }, { timeout: 350 })
    return () => { window.cancelIdleCallback(id); cancel?.() }
  }, [watch, live, turnId, turn.changes?.diffRef])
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
  const agents = steps.filter(step => step.kind === 'agent')
  const remaining = new Map(outputs)
  const tools = new Map<string, ToolDetail>()
  const blocks: MessageBlock[] = []
  const order = new Map(activity?.messages.map(m => [m.id, m.index]))
  const replies = Map.groupBy(messages, m => order.get(m.messageId) ?? steps.length)
  const commands = new Map<string, Action>()
  const change = steps.find(step => step.changes?.length && step.status === 'success')
  const diff = (inspect || row.turnId === turnId) && files.length > 0 && <TurnDiff onLink={onLink} key={turn.changes?.diffRef} turn={turn} visible={visible}
    expanded={false} files={files} workspace={workspace} root={root}
    review={inspect && turn.changes ? () => inspect({ kind: 'diff', turn, restored: entry?.restored }) : undefined}
    undo={inspect && entry?.canUndo && turn.changes ? () => inspect({ kind: 'undo', turn }) : undefined}/>
  for (const [i, step] of steps.entries()) {
    blocks.push(...replies.get(i) ?? [])
    if (step.kind === 'agent' && step !== agents[0]) continue
    if (step.changes && !step.title.startsWith('write_file') && diff && step !== change && step.status === 'success') continue
    const status = !live && step.status === 'running' ? 'stopped' : step.status
    const block: MessageBlock = { turnId, sessionId, kind: step.kind === 'plan' ? 'plan' : 'tool', messageId: 'activity', blockId: step.id,
      text: step.title, version: 1, mode: status === 'running' ? 'replace' : 'final' }
    if (step.kind === 'agent') {
      tools.set(blockKey(block), { ...step, status, card: <Agents onLink={onLink} live={live} agentId={agentId} agents={agents} onExpand={onExpand}/> })
    } else if (step.kind === 'tool') {
      const id = JSON.stringify([turnId, step.id])
      const output = outputs.get(id)
      remaining.delete(id)
      const card = step === change && diff && !step.title.startsWith('write_file') ? diff : <Command step={step} live={live} output={output} visible={visible}
        load={outputs.has(id) ? () => window.clef.readOutput(sessionId, id) : undefined} expanded={false}/>
      const kind = actionKind(step.title, step.command)
      if (!step.changes && kind !== 'separate') commands.set(blockKey(block), { card, kind, failed: step.status === 'failed' })
      tools.set(blockKey(block), { ...step, status, card })
    }
    blocks.push(block)
  }
  blocks.push(...replies.get(steps.length) ?? [])
  for (const [id, output] of remaining) {
    const block: MessageBlock = { turnId, sessionId, kind: 'tool', messageId: 'output', blockId: id, text: t('终端输出','Terminal output'), version: 1, mode: 'final' }
    tools.set(blockKey(block), { status: 'success', card: <Command output={output} load={() => window.clef.readOutput(sessionId, id)} visible={visible} expanded={false}/> })
    commands.set(blockKey(block), { card: tools.get(blockKey(block))!.card, kind: 'command', failed: false })
    blocks.push(block)
  }
  const reading: MessageBlock[] = []
  for (let i = 0; i < blocks.length;) {
    if (blocks[i].kind === 'text') { reading.push(blocks[i++]); continue }
    const start = i
    while (i < blocks.length && blocks[i].kind !== 'text') i++
    let group = blocks.slice(start, i)
    const thinking = group.filter(block => block.kind === 'reasoningSummary')
    const actions = group.filter(block => commands.has(blockKey(block)))
    if (thinking.length && actions.length) {
      group = group.flatMap(block => {
        if (block === actions[0]) return [...thinking, ...actions]
        return block.kind === 'reasoningSummary' || commands.has(blockKey(block)) ? [] : [block]
      })
    }
    for (let j = 0; j < group.length;) {
      const first = group[j]
      reading.push(first)
      if (!commands.has(blockKey(first))) { j++; continue }
      const cards: Action[] = []
      while (j < group.length && commands.has(blockKey(group[j]))) {
        const key = blockKey(group[j++])
        cards.push(commands.get(key)!)
      }
      tools.set(blockKey(first), { ...tools.get(blockKey(first))!, card: <Actions cards={cards}/> })
    }
  }
  const questions = new Map(activity?.messages.filter(m => m.questions?.length).map(m => [m.id, m.questions!]))
  const enabled = visible && !!entry && detail?.info.status !== 'archived' && row.session === sessionId &&
    !agentId && row.origin !== 'provider'
  function repliesFor(id: string, body: string) {
    return questions.get(id)?.map((question, index) =>
      <QuickReply key={JSON.stringify([turnId, id, index])} question={question} row={row} enabled={enabled}
        live={row.state === 'running' || (live && row.turnId === turnId)} body={body}/>)
  }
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
      {inspect && <div className="flex turn-head">
        <details className="chat-duration"><summary>{data?.durationMs != null ?
          data.durationMs < 1000 ? t('用时不足 1 秒','Under a second') :
          t('用时 ' + (Math.round(data.durationMs/1000) >= 60 ? Math.floor(Math.round(data.durationMs/1000)/60) + ' 分 ' : '') +
            Math.round(data.durationMs/1000)%60 + ' 秒', 'Took ' + Math.round(data.durationMs / 1000) + 's') :
          live ? t('处理中', 'Working') : t('执行详情', 'Details')}</summary>
          {row.provider} · {row.model} <Time at={activity?.messages[0]?.at ?? turn.providerEndedAt}/></details>
        {live && retryLabel(row.activity)}
        <span className="stretch"/>
      </div>}
      <Suspense>
        {inspect && data && <Usage locale={locale()} usage={data.updatedAt == null ? undefined : { source: data.source, updatedAt: data.updatedAt,
        input: data.input ?? undefined, output: data.output ?? undefined, cacheRead: data.cacheRead ?? undefined,
        cacheWrite: data.cacheWrite ?? undefined }} elapsedMs={data.durationMs ?? undefined}
        context={data.contextUsed != null && data.contextLimit != null ? { used: data.contextUsed, limit: data.contextLimit } : undefined}
        quota={quota?.usedPercent != null ? { remaining: (100 - quota.usedPercent) + '%', resetAt: quota.resetsAt ?? undefined } : undefined}
        estimate={cost(data.estimatedUsd)} billed={cost(data.billedUsd)}/>}
        <MessageBlocks onLink={onLink} key={agentId} locale={locale()} blocks={reading} tools={tools} images={activity?.images}
          resolveFile={resolveFile} onOpenFile={path => onLink(turnFile(workspace, path).href)}
          onRevealFile={path => reveal.run(async () => { await perform({ kind: 'file.reveal', sessionId, turnId, path }) })}
          afterText={block => repliesFor(block.messageId, block.text)}/>
        {reveal.message && <output>{reveal.message}</output>}
        {[...questions.keys()].filter(id => !reading.some(b => b.kind === 'text' && b.messageId === id))
          .map(id => repliesFor(id, turn.result ?? ''))}
      </Suspense>
      {!!turn.fileConflicts?.length && <div role="status" className="task-controls">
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
      {(!change || change.title.startsWith('write_file')) && diff}
      {turn.checkpoint === 'failed' && turn.checkpointError && <div role="alert" className="turn-menu">
        <span className="failed stretch">{t('检查点生成失败', 'Checkpoint failed')} · {turn.checkpointError}</span>
        {entry?.canRetryCheckpoint && <button disabled={reveal.busy} onClick={() => reveal.run(async () => {
          const result = await window.clef.taskAction({ kind: 'retryCheckpoint', sessionId, turnId })
          if (result.status === 'rejected') return result.reason
        })}>{t('重新生成检查点', 'Regenerate checkpoint')}</button>}
      </div>}
      {handoff?.(activity)}
    </div>
  </>
}
