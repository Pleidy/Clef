import { Suspense, useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import { QuickReply } from './quick-reply'
import type { MessageBlock, SessionTurn, TurnChanges } from '@clef/contracts'
import { Attachments, draftFor, Copy, Ellipsis, FileDiff, GitFork, History, Undo2, Layers, MessageBlocks, patchRows, SquareTerminal, Usage, type ToolDetail } from '@clef/desktop-ui'
import { Agents, Command, Time, TurnDiff } from './turn-cards'
import { useTask } from './actions'
import type { TurnAction } from './diff'
import type { OpenTask } from './task'
import { t } from './language'
import { displayedRequest } from './delegation'
import { blockKey } from '@clef/desktop-ui/blocks'
import type { CommandOutput, SessionRow, TaskInfo, TurnActivity } from '../ports'

const locale = () => document.documentElement.lang === 'en' ? 'en' : 'zh-CN'

function TurnMenu({ row, turn, detail, open, inspect }: {
  row: SessionRow; turn: SessionTurn; detail: TaskInfo; open: OpenTask; inspect(action: TurnAction): void
}) {
  const { turnId, sessionId } = turn
  const entry = detail.info.turns.find(item => item.turnId === turnId)!
  const { busy, run, message } = useTask()
  const failed = ['failed', 'unknown'].includes(turn.progress.at(-1)!)
  function retry() {
    return run(async () => {
      const result = await window.clef.taskAction(turnId === row.turnId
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
  function fork() {
    return run(async () => {
      const result = await window.clef.sessionAction({ kind: 'fork', sessionId, turnId, title: row.title + t(' · 分叉', ' · Fork') })
      if (result.state === 'completed') open(detail.info.runId, result.sessionId!)
      else if (result.reason === 'context-unavailable') return t('此轮没有可用的原生上下文。', 'No native context for this turn.')
      else return result.reason ?? t('结果待核对', 'Result unknown')
    })
  }
  const id = useId()
  const number = detail.info.turns.indexOf(entry) + 1
  return <div className="turn-menu">
    {failed && entry.input && <>
      <button disabled={busy} onClick={retry}>{t('重试', 'Retry')}</button>
      <button onClick={restoreDraft}>{t('放回输入框', 'Return to composer')}</button>
    </>}
    <button title={t('第 ', 'Turn ') + number + t(' 轮','')} popoverTarget={id} aria-label={t('本轮操作', 'Turn actions')}><Ellipsis size={16}/></button>
    <div id={id} popover="auto" className="turn-options" onClick={e => {
      if ((e.target as Element).closest('button')) e.currentTarget.hidePopover()
    }}>
      <button onClick={() => navigator.clipboard.writeText(turn.result || entry.input)}><Copy/>{t('复制', 'Copy')}</button>
      {!!turn.changes?.files.length && <button onClick={() => inspect({ kind: 'diff', turn, restored: entry.restored })}>
        <FileDiff/>{t('本轮差异', 'View turn diff')}{entry.restored && <small>{t('已撤销', 'Undone')}</small>}
      </button>}
      <hr/>
      {detail.info.capabilities.fork && <button disabled={busy} onClick={fork}>
        <GitFork/><span>{t('从此处分叉', 'Fork here')}<small>{t('新建子会话，保留原会话', 'Start a new child and keep this session')}</small></span>
      </button>}
      {turn.checkpoint === 'committed' && <button onClick={() => inspect({ kind: 'rewind', turn })}>
        <History/><span>{t('回退到本轮之前', 'Rewind to before this turn')}<small>{t('移除本轮及后续对话，恢复文件', 'Remove this and later turns and restore files')}</small></span>
      </button>}
      {!!turn.changes?.files.length && entry.canUndo && <button onClick={() => inspect({ kind: 'undo', turn })}>
        <Undo2/><span>{t('撤销本轮改动', 'Undo this turn’s changes')}<small>{t('只恢复本轮文件，保留对话', 'Restore this turn’s files and keep the chat')}</small></span>
      </button>}
    </div>
    {message && <output>{message}</output>}
  </div>
}

function Actions({ cards, failed }: { cards: ReactNode[]; failed: number }) {
  const [open, set] = useState(false)
  return <details className="chat-actions" onToggle={e => set(e.currentTarget.open)}>
    <summary><SquareTerminal size={15}/>{t('运行了 ' + cards.length + ' 项操作', cards.length + ' actions')}
      {failed > 0 && <span className="failed">{failed} {t('项失败', 'failed')}</span>}</summary>
    {open && cards.map((card, index) => <div key={index}>{card}</div>)}
  </details>
}

export function TurnContent({ master, handoff, agentId, row, turn, messages, outputs, detail, visible, open, inspect, onExpand, onFiles }: {
  master?: string; handoff: ReactNode; compact: boolean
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
  }, [watch, live, turnId])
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
  const agents = steps.filter(step => step.kind === 'agent')
  const remaining = new Map(outputs)
  const tools = new Map<string, ToolDetail>()
  const blocks: MessageBlock[] = []
  const order = new Map(activity?.messages.map(m => [m.id, m.index]))
  const replies = Map.groupBy(messages, m => order.get(m.messageId) ?? steps.length)
  const commands = new Map<string, boolean>()
  const change = steps.find(step => step.changes?.length && step.status === 'success')
  const diff = (inspect || row.turnId === turnId) && files.length > 0 && <TurnDiff key={turn.changes?.diffRef} turn={turn} visible={visible}
    expanded={false} files={files}
    review={inspect && turn.changes ? () => inspect({ kind: 'diff', turn, restored: entry?.restored }) : undefined}
    undo={inspect && entry?.canUndo && turn.changes ? () => inspect({ kind: 'undo', turn }) : undefined}/>
  for (const [i, step] of steps.entries()) {
    blocks.push(...replies.get(i) ?? [])
    if (step.kind === 'agent' && step !== agents[0]) continue
    if (step.changes && diff && step !== change && step.status === 'success') continue
    const block: MessageBlock = { turnId, sessionId, kind: step.kind === 'plan' ? 'plan' : 'tool', messageId: 'activity', blockId: step.id,
      text: step.title, version: 1, mode: step.status === 'running' ? 'replace' : 'final' }
    if (step.kind === 'agent') {
      tools.set(blockKey(block), { ...step, card: <Agents live={live} agentId={agentId} agents={agents} onExpand={onExpand}/> })
    } else if (step.kind === 'tool') {
      const id = JSON.stringify([turnId, step.id])
      const output = outputs.get(id)
      remaining.delete(id)
      const card = step === change && diff ? diff : <Command step={step} live={live} output={output} visible={visible}
        load={outputs.has(id) ? () => window.clef.readOutput(sessionId, id) : undefined} expanded={false}/>
      if (!step.changes) commands.set(blockKey(block), step.status === 'failed')
      tools.set(blockKey(block), { ...step, card })
    }
    blocks.push(block)
  }
  blocks.push(...replies.get(steps.length) ?? [])
  for (const [id, output] of remaining) {
    const block: MessageBlock = { turnId, sessionId, kind: 'tool', messageId: 'output', blockId: id, text: t('终端输出','Terminal output'), version: 1, mode: 'final' }
    tools.set(blockKey(block), { status: 'success', card: <Command output={output} load={() => window.clef.readOutput(sessionId, id)} visible={visible} expanded={false}/> })
    commands.set(blockKey(block), false)
    blocks.push(block)
  }
  const reading: MessageBlock[] = []
  for (let i = 0; i < blocks.length;) {
    const first = blocks[i]
    reading.push(first)
    if (!commands.has(blockKey(first))) { i++; continue }
    const cards: ReactNode[] = []
    let failed = 0
    while (i < blocks.length && commands.has(blockKey(blocks[i]))) {
      const key = blockKey(blocks[i++])
      cards.push(tools.get(key)?.card)
      if (commands.get(key)) failed++
    }
    tools.set(blockKey(first), { ...tools.get(blockKey(first))!, card: <Actions cards={cards} failed={failed}/> })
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
    {entry?.input && <div className="turn-input"><Attachments files={attachments} preview={preview}/>{input.join('\n')}</div>}
    {entry?.steers?.map(m => <div className="turn-input" key={m.messageId}>{t('插话', 'Steer')} · {m.prompt}</div>)}
    <div className={'turn-response' + (!messages.length && steps.length && live ? ' tools-only' : '')}>
      <div className="flex turn-head">
        <details className="chat-duration"><summary>{data?.durationMs != null ?
          data.durationMs < 1000 ? t('用时不足 1 秒','Under a second') :
          t('用时 ' + (Math.round(data.durationMs/1000) >= 60 ? Math.floor(Math.round(data.durationMs/1000)/60) + ' 分 ' : '') +
            Math.round(data.durationMs/1000)%60 + ' 秒', 'Took ' + Math.round(data.durationMs / 1000) + 's') :
          live ? t('处理中', 'Working') : t('执行详情', 'Details')}</summary>
          {row.provider} · {row.model} <Time at={activity?.messages[0]?.at ?? turn.providerEndedAt}/></details>
        <span className="stretch"/>
        {inspect && detail && entry && <TurnMenu row={row} turn={turn} detail={detail} open={open} inspect={inspect}/>}
      </div>
      <Suspense>
        {data && <Usage locale={locale()} usage={data.updatedAt == null ? undefined : { source: data.source, updatedAt: data.updatedAt,
        input: data.input ?? undefined, output: data.output ?? undefined, cacheRead: data.cacheRead ?? undefined,
        cacheWrite: data.cacheWrite ?? undefined }} elapsedMs={data.durationMs ?? undefined}
        context={data.contextUsed != null && data.contextLimit != null ? { used: data.contextUsed, limit: data.contextLimit } : undefined}
        quota={quota?.usedPercent != null ? { remaining: (100 - quota.usedPercent) + '%', resetAt: quota.resetsAt ?? undefined } : undefined}
        estimate={cost(data.estimatedUsd)} billed={cost(data.billedUsd)}/>}
        <MessageBlocks key={agentId} locale={locale()} blocks={reading} tools={tools} images={activity?.images}
          afterText={block => repliesFor(block.messageId, block.text)}/>
        {[...questions.keys()].filter(id => !reading.some(b => b.kind === 'text' && b.messageId === id))
          .map(id => repliesFor(id, turn.result ?? ''))}
      </Suspense>
      {!change && diff}
      {handoff}
    </div>
  </>
}
