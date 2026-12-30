import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { OutputStore } from '@clef/output'
import { toolUpdates } from '@clef/product'
import type { Tool } from '@clef/export'

function describe(value: unknown) {
  return typeof value === 'string' ? value : JSON.stringify(value)
}

export async function* frames(directory: string, turnId: string, cursor?: {offset: number; length: number}, maxBytes = Infinity) {
  const folder = join(directory, 'outputs')
  const name = createHash('sha256').update(turnId).digest('hex') + '.blocks'
  const file = await stat(join(folder, name)).catch(() => null)
  if (!file || file.size > maxBytes) return
  const output = new OutputStore(folder, 0)
  await output.open(turnId, true)
  try {
    let offset = 0
    for await (const line of output.lines(turnId)) {
      if (cursor) {
        cursor.offset = offset
        cursor.length = Buffer.byteLength(line)
        offset += cursor.length + 1
      }
      let frame
      try { frame = JSON.parse(line) } catch { continue }
      yield frame
    }
  } finally {
    await output.close(turnId)
  }
}

export async function* archivedCommands(directory: string, turnId: string) {
  const tools = toolUpdates()
  for await (const frame of frames(directory, turnId)) {
    for (const update of tools(frame)) {
      if (update.status === 'completed' && update.aggregatedOutput) {
        yield { commandId: JSON.stringify([turnId, update.id]), bytes: Buffer.from(update.aggregatedOutput) }
      }
    }
    const item = frame?.method === 'item/completed' && frame.params?.item
    if (item?.type === 'commandExecution' && item.aggregatedOutput) {
      yield { commandId: JSON.stringify([turnId, item.id]), bytes: Buffer.from(item.aggregatedOutput) }
    }
  }
}

// Select public tool records only. The same stream contains handshake
// frames, private reasoning and deltas that don't belong in a transcript.
export async function toolSteps(directory: string, turnId: string) {
  const steps = new Map<string, Tool>()
  const tools = toolUpdates()
  for await (const frame of frames(directory, turnId)) {
    const item = frame?.method === 'item/completed' && frame.params?.item
    if (item && ['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall'].includes(item.type)) {
      steps.set(item.id, { name: item.tool ?? item.type, status: item.status,
        input: describe(item.command ?? item.arguments ?? item.changes),
        output: describe(item.aggregatedOutput ?? item.result ?? item.error) })
    }
    for (const update of tools(frame)) {
      steps.set(update.id, { name: update.tool ?? update.type, status: update.status,
        input: describe(update.prompt ? { role: update.title, prompt: update.prompt } : update.arguments ?? update.changes), output: describe(update.result) })
    }
  }
  return [...steps.values()]
}
