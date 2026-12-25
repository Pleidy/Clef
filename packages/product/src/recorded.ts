import { ProcessLog, type ProcessStep } from './segments.ts'
import { dispatchIds, recordedAction } from './summary.ts'

type Item =
  | { kind: 'tool'; tool: Parameters<typeof recordedAction>[0] & {images?: string[]}; output?: string; outputLength?:number; exitCode?: number }
  | { kind: 'thinking' | 'notification' | 'commentary'; text: string }
  | { kind: 'steps'; steps: {title: string}[] }
  | { kind: 'question' | 'steer' }

export function recordedProcess(turn: { process: Item[]; processCount: number; answer?: string }, pictures?: Record<number,string[]>) {
  const log = new ProcessLog()
  const offset = turn.processCount - turn.process.length
  for (const [index, item] of turn.process.entries()) {
    const id = String(offset + index)
    switch (item.kind) {
      case 'commentary': log.body(id, item.text); break
      case 'question':
      case 'steer': log.steer(id); break
      case 'steps':
        log.step({ id, category: 'plan', name: 'plan', status: 'done', value: item.steps.map(s => s.title).join('\n') })
        break
      case 'notification':
      case 'thinking':
        log.step({ id, category: 'thinking', name: item.kind, status: 'done', value: item.text })
        break
      case 'tool': {
        const step: ProcessStep = { id, ...recordedAction(item.tool), output: item.output, outputTruncated: !!item.outputLength && item.outputLength > (item.output?.length ?? 0), exitCode: item.exitCode,
          images: pictures?.[index] ?? item.tool.images }
        const [session] = dispatchIds(step)
        if (session) {
          step.category = 'agent'
          step.agentId = session
        } else if (step.category === 'agent') {
          step.agentId = /\b(?:agent_id|agentId)["']?\s*[:=]\s*["']?([\w.-]+)/.exec(item.output ?? '')?.[1]
        }
        log.step(step)
      }
    }
  }
  if (turn.answer) log.body(String(turn.processCount), turn.answer)
  return log
}
