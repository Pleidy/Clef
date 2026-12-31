import { constants, open, stat, type FileHandle } from 'node:fs/promises'
import type { NativeHistorySession } from '@clef/contracts'
import { textOf, userText } from './content.ts'

type Driver = NativeHistorySession['driver']

// Only a turn or its work advances the list. Provider bookkeeping can carry a
// perfectly valid timestamp too (e.g. token_count, cost-state or a title edit).
export function activityTime(driver: Driver, row: Record<string, any>): number {
  if (!row || row.isMeta || row.isSidechain || row.isCompactSummary || row.isVisibleInTranscriptOnly) return 0
  const { type, payload } = row
  const raw = driver === 'agy' ? row.created_at : row.timestamp
  const at = typeof raw === 'string' ? Date.parse(raw) : raw
  if (!Number.isSafeInteger(at) || at <= 0) return 0
  switch (driver) {
    case 'claude':
      if ((type !== 'user' && type !== 'assistant') || !row.message) return 0
      break
    case 'codex':
      if (type === 'event_msg') {
        if (payload?.type === 'item_completed') {
          if (!['UserMessage', 'AgentMessage', 'CommandExecution', 'FileChange', 'McpToolCall',
            'ImageView', 'WebSearch', 'ImageGeneration'].includes(payload.item?.type)) return 0
        } else if (!['user_message', 'agent_message', 'task_started', 'task_complete', 'task_failed',
          'turn_aborted', 'exec_command_begin', 'exec_command_end', 'patch_apply_end'].includes(payload?.type)) return 0
      } else if (type === 'response_item' && payload) {
        if (payload.type === 'message' || !payload.type) {
          if (payload.role !== 'user' && payload.role !== 'assistant') return 0
          if (payload.role === 'user') {
            const text = textOf(payload.content)
            if (text && !userText(text).trim()) return 0
          }
        } else if (!['function_call', 'function_call_output', 'custom_tool_call', 'custom_tool_call_output',
          'reasoning', 'web_search_call', 'image_generation_call'].includes(payload.type)) return 0
      } else return 0
      break
    case 'gemini':
      if (type !== 'user' && type !== 'gemini') return 0
      break
    case 'agy':
      if (!(type === 'USER_INPUT' && row.source === 'USER_EXPLICIT') &&
          !((type === 'PLANNER_RESPONSE' || type === 'GENERIC') && row.source === 'MODEL')) return 0
      break
  }
  return at
}

// Walk complete JSON lines from the end without reading an entire conversation.
export async function* backwards(fd: FileHandle, size: number, head=Infinity) {
  const tail: Buffer[] = []
  let end = size
  while (end > 0) {
    const length = Math.min(end, 65536)
    end -= length
    const chunk = Buffer.allocUnsafe(length)
    const { bytesRead } = await fd.read(chunk, 0, length, end)
    let stop = bytesRead
    while (stop > 0) {
      const start = chunk.lastIndexOf(10, stop - 1) + 1
      const part = chunk.subarray(start, stop)
      if (!start && end) {
        if(part.length>=head)tail.length=0
        tail.push(part.subarray(0,head))
        break
      }
      stop = start - 1
      const line = tail.length && part.length<head ? Buffer.concat([part, ...tail.reverse()]).subarray(0,head) : part.subarray(0,head)
      tail.length = 0
      if (line.length) yield { line, offset: end + start }
    }
  }
}

// Discovery polls frequently. Cache only the timestamp and observed model.
const times = new Map<string, { stamp: string, at: number, model?:string }>()
export async function lastActivity(driver: Driver, file: string) {
  return (await lastEntry(driver,file)).at
}
export async function lastEntry(driver: Driver, file: string) {
  const info = await stat(file)
  const stamp = [driver, info.ino, info.size, info.mtimeMs, info.ctimeMs].join('/')
  const cached = times.get(file)
  if (cached?.stamp === stamp) return cached
  await using fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
  let at = 0, model:string|undefined
  for await (const { line } of backwards(fd, info.size)) {
    let row
    try { row = JSON.parse(line.toString()) } catch { continue }
    at ||= activityTime(driver, row)
    if(driver==='agy' && !model && typeof row?.model==='string')model=row.model.trim() || undefined
    if (at && (driver!=='agy'||model)) break
  }
  if (times.size >= 4096) times.delete(times.keys().next().value!)
  const entry={stamp,at,model}
  times.set(file,entry)
  return entry
}
