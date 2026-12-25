import { bookkeeping } from '@clef/provider-admin/turns'
import type { PhoneChild } from '@clef/contracts'

type Row = Omit<PhoneChild, 'type' | 'subscriptionId' | 'turnId' | 'line'>
type Line = NonNullable<PhoneChild['line']>
type Child = { row: Row, lines: Map<string, Line> }
export type ChildListener = (row: Row, line?: Line) => void
type Block = { type?: string, text?: string, name?: string, id?: string, tool_use_id?: string, is_error?: boolean,
  content?: string | { type: string, text?: string }[], input?: { prompt?: string, description?: string, model?: string } }
type Frame = { method?: string, parent_tool_use_id?: string, message?: { id?: string, content?: Block[] },
  params?: { threadId?: string, tokenUsage?: { total?: { totalTokens?: number } }, turn?: { startedAt?: number, completedAt?: number, status?: string },
    item?: { id?: string, type?: string, tool?: string, agentThreadId?: string, agentPath?: string, kind?: string,
      text?: string, summary?: string[], status?: string, prompt?: string, model?: string, reasoningEffort?: string, startedAtMs?: number, completedAtMs?: number,
      receiverThreadIds?: string[], agentsStates?: Record<string, { status?: string, message?: string }> } } }

const tools = new Map(Object.entries({ commandExecution: '运行命令', fileChange: '修改文件', mcpToolCall: '调用工具',
  imageGeneration: '生成图片', imageView: '查看图片', webSearch: '搜索网页', dynamicToolCall: '调用工具' }))
const text = (v: unknown) => typeof v === 'string' ? v.trim() : ''
const stamp = (n?: number) => n && Number.isSafeInteger(n) && n > 0 ? n : undefined
const seconds = (n?: number) => n && stamp(n * 1000)
const title = (prompt: string) => prompt.split('\n')[0]!.replace(/^.*?[。！]请/, '请').slice(0, 64)

// Reuse the same allowlist for live traffic and archived turns. A provider thread
// is not a Clef session or an address to which a phone may send a command.
export class ChildThreads {
  private children = new Map<string, Child>()
  private root?: string
  private listeners = new Set<ChildListener>()
  private fallback?: number
  constructor(fallback?: number) { this.fallback = fallback }

  follow(fn: ChildListener) {
    for (const { row, lines } of this.children.values()) {
      if (!lines.size) fn(row)
      for (const line of lines.values()) fn(row, line)
    }
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }
  private emit(child: Child, line?: Line) {
    if (line) {
      if (!line.text || child.lines.get(line.id)?.text === line.text) return
      child.lines.set(line.id, line)
    }
    for (const listener of this.listeners) listener(child.row, line)
  }
  private line(c: Child, key: string, kind: Line['kind'], value: string) {
    // Keep individual packets under the relay budget, even for large answers.
    for (let i = 0; i < value.length; i += 8000) {
      this.emit(c, { id: key + '/' + i, kind, text: value.slice(i, i + 8000) })
    }
  }
  private start(id: string, name: string, at?: number, model?: string) {
    const known = this.children.get(id)
    if (known) return known
    const child: Child = { row: { childId: id, title: title(name) || '子会话', model: text(model) || undefined,
      state: 'running', startedAt: stamp(at) ?? this.fallback }, lines: new Map() }
    this.children.set(id, child)
    this.emit(child)
    return child
  }
  private end(c: Child, status?: string, at?: number) {
    if (c.row.state !== 'running' && c.row.endedAt) return
    const state = status === 'completed' ? 'completed' : status === 'failed' || status === 'errored' || status === 'interrupted' ? 'failed' : 'stopped'
    c.row = { ...c.row, state, endedAt: stamp(at) ?? c.row.endedAt }
    this.emit(c)
  }
  finish(at?: number) {
    for (const c of this.children.values()) {
      if (!c.row.endedAt) this.end(c, c.row.state, at)
    }
  }

  // True means this frame belongs outside the parent's activity and assets.
  observe(frame: Frame, now?: number) {
    const p = frame?.params, item = p?.item, thread = p?.threadId
    if (!this.root && frame?.method === 'turn/started' && thread) this.root = thread
    const done = frame?.method === 'item/completed'
    const child = thread && this.children.get(thread)
    if (child) {
      const total = p?.tokenUsage?.total?.totalTokens
      if (frame.method === 'thread/tokenUsage/updated' && total != null && Number.isSafeInteger(total) && total >= 0) {
        child.row = { ...child.row, tokens: total }
        this.emit(child)
      }
      if (frame.method === 'turn/started') {
        child.row = { ...child.row, state: 'running', startedAt: seconds(p?.turn?.startedAt) ?? child.row.startedAt, endedAt: undefined }
        this.emit(child)
      } else if (frame.method === 'turn/completed') {
        this.end(child, p?.turn?.status, seconds(p?.turn?.completedAt) ?? now)
      }
      if (item?.id && (done || frame.method === 'item/started')) {
        const label = tools.get(item.type ?? '')
        if (label) this.line(child, item.id, 'step', label + (done ? item.status === 'failed' ? ' · 失败' : ' · 完成' : '…'))
        if (done && item.type === 'agentMessage') this.line(child, item.id, 'text', text(item.text))
        if (done && item.type === 'reasoning' && Array.isArray(item.summary)) {
          this.line(child, item.id, 'summary', item.summary.map(text).filter(Boolean).join('\n'))
        }
      }
      return true
    }
    if (this.root && thread && this.root !== thread) return true
    if (item?.type === 'collabAgentToolCall') {
      this.root ??= thread
      if (!done || !Array.isArray(item.receiverThreadIds)) return true
      for (const id of item.receiverThreadIds) {
        if (!text(id) || id === this.root) continue
        const state = item.agentsStates?.[id]
        const c = item.tool === 'spawnAgent' ? this.start(id, text(item.prompt), stamp(item.completedAtMs) ?? now, item.model)
          : this.children.get(id)
        if (c && text(item.reasoningEffort)) {
          c.row = { ...c.row, effort: text(item.reasoningEffort) }
          this.emit(c)
        }
        if (!c) continue
        if (item.id && (item.tool === 'spawnAgent' || item.tool === 'sendInput')) this.line(c, item.id, 'prompt', text(item.prompt))
        const message = text(state?.message)
        if (message && ![...c.lines.values()].some(l => l.kind === 'text' && l.text === message.slice(0, 8000))) {
          this.line(c, 'result/' + id, 'text', message)
        }
        if (['completed','failed','errored','shutdown','interrupted'].includes(state?.status ?? '') || item.tool === 'closeAgent') {
          this.end(c, state?.status, stamp(item.completedAtMs) ?? now)
        }
      }
      return true
    }
    if (item?.type === 'subAgentActivity' && text(item.agentThreadId)) {
      const c = this.start(item.agentThreadId!, text(item.agentPath), stamp(item.startedAtMs) ?? now)
      if (item.kind === 'completed' || item.kind === 'interrupted') this.end(c, item.kind, stamp(item.completedAtMs) ?? now)
      return true
    }
    const parent = frame?.parent_tool_use_id
    const blocks = frame?.message?.content
    if (!Array.isArray(blocks)) return !!parent
    for (const [i, b] of blocks.entries()) {
      const c = parent && this.children.get(parent)
      if (c && b?.type === 'text') this.line(c, (frame.message?.id ?? 'message') + '/' + i, 'text', text(b.text))
      if (c && b?.type === 'tool_use' && b.id && !bookkeeping(b.name ?? '')) this.line(c, b.id, 'step', text(b.name))
      if (parent) continue
      if (b?.type === 'tool_use' && b.id && ['Agent', 'Task'].includes(b.name ?? '')) {
        const task = this.start(b.id, text(b.input?.description) || text(b.input?.prompt), now, b.input?.model)
        this.line(task, b.id, 'prompt', text(b.input?.prompt))
      }
      const task = b?.tool_use_id && this.children.get(b.tool_use_id)
      if (task && b.type === 'tool_result') {
        const result = Array.isArray(b.content) ? b.content.filter(x => x?.type === 'text').map(x => text(x.text)).join('\n') : text(b.content)
        if (![...task.lines.values()].some(l => l.kind === 'text' && l.text === result)) this.line(task, 'result', 'text', result)
        this.end(task, b.is_error ? 'failed' : 'completed', now)
      }
    }
    return !!parent
  }
}
