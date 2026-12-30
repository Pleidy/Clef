import { planSteps, type Checklist } from '@clef/provider-admin/turns'
import { parseSystemNotification } from '@clef/contracts'
import { shellBody, type toolUpdates } from '@clef/product'
import { claudeUpdatePrefix, ProcessLog, operation, toolCategory, dispatchIds, type ProcessStep } from '@clef/product/process'
import { operationDetails } from './operation.ts'

type Update = ReturnType<ReturnType<typeof toolUpdates>>[number]
type Picture = { path: string } | { offset: number; length: number; index: number } | { tool: string; index: number }
type Cursor = { offset: number; length: number }

export function inlineImages(frame: any): { id: string; data: string }[] {
  const images: { id: string; data: string }[] = []
  function collect(id: string, parts: any) {
    if (!Array.isArray(parts)) return
    for (const part of parts) {
      const image = part?.type === 'content' ? part.content : part
      const data = image?.source?.data ?? image?.source?.base64 ?? image?.data
      if (image?.type === 'image' && typeof data === 'string') images.push({ id, data })
    }
  }
  const p = frame.params
  collect(p?.item?.id, p?.item?.result?.content)
  collect(p?.update?.toolCallId, p?.update?.content)
  collect(frame.toolCallId, frame.result?.content)
  if (Array.isArray(frame.message?.content)) {
    for (const b of frame.message.content) if (b.type === 'tool_result') collect(b.tool_use_id, b.content)
  }
  return images
}

// Both the live projection and the archive use the provider's first event as the anchor.
export class TurnRecorder {
  readonly listeners = new Set<(log: TurnRecorder) => void>()
  readonly log = new ProcessLog()
  checklist?: Checklist
  readonly pictures: Picture[] = []
  private steps = new Map<string, ProcessStep>()
  private starts = new Map<string, number>()
  private offsets = new Map<string, number>()
  private seenSteers = new Set<string>()
  private pi = 0
  private thought = 0
  private agyText = false
  private opening = false
  private turnId: string
  private live: boolean
  constructor(turnId: string, live = false) {
    this.turnId = turnId
    this.live = live
  }
  private body(id: string, text: string, fixed = false) {
    if (!text) return
    const offset = this.offsets.get(id) ?? 0
    this.log.body(id, this.live && !fixed ? '' : text, offset || undefined)
    this.offsets.set(id, offset + text.length)
  }
  private plan(items: Parameters<typeof planSteps>[0]) {
    const steps=planSteps(items)
    this.checklist={steps}
    this.note('plan',steps.map(s=>s.title).join('\n'),'plan')
  }
  private note(category: string, value: string, id = 'note/' + this.thought++) {
    if (value) this.log.step({ id, name: category, value, category, status: 'done' })
  }
  private picture(id: string, source: Picture) {
    const step = this.steps.get(id)
    if (!step) return
    if ('tool' in source) source.index = step.images?.length ?? 0
    ;(step.images ??= []).push(String(this.pictures.push(source) - 1))
    this.log.step(step)
  }
  private task(id: string, status: string, at?: number) {
    const step = this.steps.get(id)
    if (step?.category !== 'background') return
    step.status = status === 'completed' ? 'done' : 'failed'
    const start = this.starts.get(id)
    if (start && at) step.ms = at - start
    this.log.step(step)
  }
  private item(item: any, done: boolean, at?: number, background = false) {
    const { type, tool, arguments: input, commandActions } = item
    if (!item.id) return
    if (type === 'agentMessage' || type === 'plan') {
      if (done) this.body(item.id, item.text, type === 'plan')
      return
    }
    if (type === 'reasoning') {
      if (done && Array.isArray(item.summary)) this.note('thinking', item.summary.join('\n'), item.id)
      return
    }
    if (!['commandExecution','fileChange','mcpToolCall','dynamicToolCall','webSearch','webSearchCall','imageView','imageGeneration','collabAgentToolCall','subAgentActivity'].includes(type)) return
    if (type === 'collabAgentToolCall' && tool !== 'spawnAgent' || item.kind === 'interacted') return
    const name = tool ?? type
    const fields = operation(type === 'commandExecution' ? type : name, input, item.kind, item.paths, commandActions)
    if (fields.category === 'internal') return
    const agent = type === 'collabAgentToolCall' || type === 'subAgentActivity' || toolCategory(name) === 'agent'
    const agentId = item.receiverThreadIds?.[0] ?? item.agentThreadId ?? (agent ? item.id : undefined)
    const id = item.agentThreadId ?? item.id
    const old = this.steps.get(id)
    const start = this.starts.get(id) ?? item.startedAtMs ?? at
    if (start != null) this.starts.set(id, start)
    const end = item.completedAtMs ?? at
    let outputTruncated: true | undefined
    const d = type === 'imageGeneration' ? {} : operationDetails(item, start != null && end != null ? end - start : undefined,()=>{outputTruncated=true})
    const failed = ['failed','declined'].includes(item.status) || item.kind === 'interrupted' || !!item.exitCode || item.result?.isError
    const category = agent ? 'agent' : type === 'fileChange' ? 'edit' : type === 'imageView' ? 'read'
      : type === 'webSearchCall' ? 'search' : background || old?.category === 'background' ? 'background'
      : fields.category ?? old?.category ?? toolCategory(name)
    const status = failed ? 'failed' : !done || category === 'background' && name === 'Bash' ? 'running' : 'done'
    const step: ProcessStep = {
      id, name, category, status, agentId,
      paths: item.changes?.map((c: {path: string}) => c.path) ?? fields.paths ?? (item.path ? [item.path] : old?.paths),
      value: fields.query ?? item.query ?? item.title ?? input?.description ?? item.prompt ?? d.detail ?? old?.value ?? '',
      command: item.command ? shellBody(item.command) : d.command ?? old?.command,
      ms: d.durationMs, additions: d.additions ?? old?.additions, deletions: d.deletions ?? old?.deletions,
      output: d.output, outputTruncated,
      error: d.error ?? (failed ? d.output : undefined), exitCode: item.exitCode,
    }
    const sessions = dispatchIds(step)
    if (sessions.length) {
      step.agentId = sessions[0]
      step.category = 'agent'
      for (const child of sessions.slice(1)) this.log.step({ ...step, id:id+'/'+child,agentId:child })
    }
    this.log.step(step)
    if (!old) this.steps.set(id, step)

  }

  observe(frame: any, updates: Update[], steers?: {messageId: string}[], cursor?: Cursor, imagePath?: string) {
    if (!frame || frame.parent_tool_use_id) return
    const p = frame.params, u = p?.update, item = p?.item
    const at = typeof frame.timestamp === 'string' ? Date.parse(frame.timestamp) : frame.timestamp ?? frame.emittedAtMs
    if (frame.id === 'initialize' && !frame.method) this.opening = true
    if (!frame.method && (frame.id === 'resume' || frame.id === 'open')) this.opening = false
    const steerId = frame.type === 'user' ? frame.uuid : item?.type === 'userMessage' ? item.clientUserMessageId ?? item.id
      : u?.sessionUpdate === 'user_message_chunk' ? u.messageId : frame.result?.turnId ? frame.id : undefined
    if (steerId && !this.seenSteers.has(steerId) && steers?.some(s => s.messageId === steerId)) {
      this.seenSteers.add(steerId)
      this.log.steer(steerId)
    }
    if (frame.method === 'turn/plan/updated' && Array.isArray(p.plan))
      this.plan(p.plan)
    if (frame.type === 'message_start' && frame.message?.role === 'assistant') this.pi++
    const blocks = frame.message?.content
    if (Array.isArray(blocks) && (frame.type === 'assistant' || frame.type === 'message_end' && frame.message.role === 'assistant')) {
      for (const b of blocks) {
        if (b.type === 'text') this.body(frame.type === 'message_end' ? 'pi-' + this.pi : frame.message.id, b.text)
        if (b.type === 'thinking') {
          if (frame.type === 'assistant' && frame.thinking_display === 'updates' && b.thinking?.trim())
            this.body(claudeUpdatePrefix + frame.message.id, b.thinking)
          else this.note('thinking', b.thinking)
        }
        if (b.type === 'tool_use' && b.name === 'TodoWrite' && Array.isArray(b.input?.todos))
          this.plan(b.input.todos)
        if (b.type === 'tool_use') {
          const call = updates.find(v => v.id === b.id)
          if (call) this.item(call, false, at)
        }
      }
    }
    if (frame.type === 'user') {
      for (const text of Array.isArray(blocks) ? blocks.map(b => b.text) : [blocks]) {
        if (typeof text !== 'string') continue
        const note = parseSystemNotification(text)
        if (note?.toolUseId && note.status) this.task(note.toolUseId, note.status, at)
      }
    }
    if (frame.type === 'system') {
      const step = this.steps.get(frame.tool_use_id)
      if (frame.subtype === 'task_started' && frame.is_backgrounded && step?.name === 'Bash') { step.category = 'background'; this.log.step(step) }
      if (frame.subtype === 'task_notification') this.task(frame.tool_use_id, frame.status, at)
    }
    if (!this.opening && u?.content?.type === 'text') {
      if (u.sessionUpdate === 'agent_message_chunk') this.body(u.messageId ?? this.turnId, u.content.text)
      if (u.sessionUpdate === 'agent_thought_chunk') this.note('thinking', u.content.text)
    }
    if (frame.step_update?.step_type === 'agent_response' && frame.step_update.text_delta) {
      this.agyText = true
      this.body(this.turnId, frame.step_update.text_delta)
    }
    if (frame.event === 'result' && !this.agyText && frame.result?.response) this.body(this.turnId, frame.result.response)
    if (frame.type === 'item.completed' && frame.item?.type === 'agent_message') this.body(frame.item.id, frame.item.text)
    if (frame.type === 'text' && frame.part?.text) this.body(String(++this.pi), frame.part.text)
    if (item && (frame.method === 'item/started' || frame.method === 'item/completed')) this.item(item, frame.method === 'item/completed', at)
    if (frame.type !== 'assistant') for (const update of updates)
      this.item(update, update.status !== 'running', at, !!(frame.tool_use_result ?? frame.toolUseResult)?.backgroundTaskId)
    if (imagePath) this.picture(item.id, {path:imagePath})
    if (updates.length || item?.result) for (const [index, image] of inlineImages(frame).entries())
      this.picture(image.id, cursor ? { ...cursor, index } : { tool:image.id, index })
    if (item || updates.length || steerId || frame.type === 'assistant' || frame.type === 'message_end' ||
        frame.type === 'system' || u || frame.step_update || frame.method === 'turn/plan/updated')
      for (const notify of this.listeners) notify(this)
  }
}
