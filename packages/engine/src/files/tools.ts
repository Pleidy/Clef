import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { OutputStore } from '@clef/output'
import type { Tool } from '@clef/export'

function describe(value: unknown) {
  return typeof value === 'string' ? value : JSON.stringify(value)
}

export async function* frames(directory: string, turnId: string) {
  const folder = join(directory, 'outputs')
  const name = createHash('sha256').update(turnId).digest('hex') + '.blocks'
  if (!await stat(join(folder, name)).catch(() => null)) return
  const output = new OutputStore(folder, 0)
  await output.open(turnId)
  try {
    for await (const line of output.lines(turnId)) {
      let frame
      try { frame = JSON.parse(line) } catch { continue }
      yield frame
    }
  } finally {
    await output.close(turnId)
  }
}

export async function* archivedCommands(directory: string, turnId: string) {
  for await (const frame of frames(directory, turnId)) {
    const item = frame?.method === 'item/completed' && frame.params?.item
    if (item?.type === 'commandExecution' && item.aggregatedOutput) {
      yield { commandId: JSON.stringify([turnId, item.id]), bytes: Buffer.from(item.aggregatedOutput) }
    }
  }
}

// Select completed tool records only. The same stream contains stderr, handshake
// frames, private reasoning and deltas that don't belong in a transcript.
export async function toolSteps(directory: string, turnId: string) {
  const steps = new Map<string, Tool>()
  for await (const frame of frames(directory, turnId)) {
    const item = frame?.method === 'item/completed' && frame.params?.item
    if (item && ['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall'].includes(item.type)) {
      steps.set(item.id, { name: item.tool ?? item.type, status: item.status,
        input: describe(item.command ?? item.arguments ?? item.changes),
        output: describe(item.aggregatedOutput ?? item.result ?? item.error) })
    }
    if (!Array.isArray(frame?.message?.content)) continue
    for (const block of frame.message.content) {
      if (block.type === 'tool_use') steps.set(block.id, { name: block.name, input: describe(block.input) })
      if (block.type === 'tool_result') {
        const step = steps.get(block.tool_use_id)
        if (step) Object.assign(step, { status: block.is_error ? 'failed' : 'completed', output: describe(block.content) })
      }
    }
  }
  return [...steps.values()]
}
