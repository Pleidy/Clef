import type { ProcessAction } from './process.ts'

export type ProcessStep = ProcessAction & {
  id: string
  category?: string
  paths?: string[]
  outputTruncated?: boolean
  exitCode?: number
  error?: string
  additions?: number
  deletions?: number
  agentId?: string
  images?: string[]
}
export type ProcessSegment = {
  messageId?: string
  start?: number
  text?: string
  steerId?: string
  counts: ReturnType<typeof tally>
  images?: string[]
  imageCount?: number
  thinking?: boolean
  plan?: boolean
  truncated?: boolean
}
export type TurnProcess = {
  segments: ProcessSegment[]
  finalStart: number
  collapsible: boolean
  running?: string
  truncated?: boolean
  from?: number
}

import { canFold, claudeUpdatePrefix, isOperation, operationLabel, tally } from './summary.ts'

type Section = { body: Omit<ProcessSegment, 'counts'>; steps: ProcessStep[]; boundary?: boolean; cached?: ProcessSegment; running?: string }

// Identity is assigned on first sight, even when a later operation finishes first.
export class ProcessLog {
  private sections: Section[] = []
  private entries = new Map<string, {step:ProcessStep; section:Section}>()
  private section() {
    return this.sections.at(-1) ?? this.append({})
  }
  private append(body: Section['body']) {
    const section: Section = { body, steps: [] }
    this.sections.push(section)
    return section
  }
  body(messageId: string, text: string, start?: number) {
    const last = this.sections.at(-1)
    if (last?.body.messageId === messageId && !last.boundary) {
      if (text) { last.body.text = (last.body.text ?? '') + text; last.cached = undefined }
      return
    }
    this.append({ messageId, text: text || undefined, start })
  }
  steer(steerId: string) {
    this.append({ steerId })
  }
  step(step: ProcessStep) {
    if (step.category === 'internal') return
    const old = this.entries.get(step.id)
    if (old) {
      Object.assign(old.step, step)
      old.section.cached = undefined
      return
    }
    const section = this.section()
    section.cached = undefined
    this.entries.set(step.id, {step,section})
    if (isOperation(step.category)) section.boundary = true
    if (step.category !== 'image') section.steps.push(step)
  }
  details(index: number) {
    return this.sections[index]?.steps
  }
  snapshot(complete: boolean): TurnProcess {
    const last = this.sections.findLastIndex(s => s.boundary || s.body.messageId?.startsWith(claudeUpdatePrefix))
    const finalStart = last + 1
    let longest = 0, length = 0, running: string | undefined
    const segments = this.sections.map((section, index) => {
      const {body, steps} = section
      const size = body.text?.trim().length ?? 0
      if (index < finalStart) longest = Math.max(longest, size)
      else length += size
      if (section.cached) {
        running = section.running ?? running
        return section.cached
      }
      section.running = undefined
      const segment: ProcessSegment = { ...body, counts: tally(steps) }
      const images = steps.flatMap(s => s.images ?? [])
      if (images.length) {
        segment.images = images.slice(0, 3)
        segment.imageCount = images.length
      }
      for (const step of steps) {
        if (step.category === 'thinking') segment.thinking = true
        if (step.category === 'plan') segment.plan = true
        if (step.status === 'running' && isOperation(step.category)) section.running = operationLabel(step)
      }
      running = section.running ?? running
      section.cached = segment
      return segment
    })
    return { segments, finalStart, collapsible: complete && last >= 0 && canFold(length, longest), running }
  }
}
