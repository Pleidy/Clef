import { frames } from '../../files/tools.ts'
import { join } from 'node:path'
import { OutputStore } from '@clef/output'
import type { PhoneFrame } from '@clef/contracts'
import type { TurnProcess } from '@clef/product/process'
import { inlineImages, type TurnRecorder } from '../../projections/process.ts'
import { clip } from '../../projections/operation.ts'

const limit = 64 * 1024
export function boundProcess(value: TurnProcess) {
  let excess = Buffer.byteLength(JSON.stringify(value)) - limit
  if (excess <= 0) return value
  value.segments = value.segments.map(s=>({...s}))
  value.truncated = true
  // The full bodies stay addressable by index. Trim commentary before the answer.
  for (const segment of value.segments) {
    if (!segment.text) continue
    const size = Buffer.byteLength(JSON.stringify(segment.text))
    segment.text = clip(segment.text, Math.max(0, size - excess - 64))
    segment.truncated = true
    excess += Buffer.byteLength(JSON.stringify(segment.text)) + 17 - size
    if (excess <= -20) break
  }
  // A turn with thousands of separate operations can exceed the budget even without text.
  while (Buffer.byteLength(JSON.stringify(value)) > limit) {
    value.segments.length = Math.floor(value.segments.length * 0.9)
    value.finalStart = Math.min(value.finalStart, value.segments.length)
    value.collapsible = false
  }
  return value
}

export async function imageData(directory: string, turnId: string, source: Exclude<TurnRecorder['pictures'][number],{path:string}>) {
  if ('tool' in source) {
    let index = 0
    for await (const frame of frames(directory, turnId)) {
      if (!frame || frame.parent_tool_use_id) continue
      for (const image of inlineImages(frame)) {
        if (image.id === source.tool && index++ === source.index) return Buffer.from(image.data,'base64')
      }
    }
    throw Error('图片不可用')
  }
  const store = new OutputStore(join(directory, 'outputs'), 0)
  await store.open(turnId, true)
  try {
    const page = await store.read(turnId, source.offset, source.length)
    const frame = JSON.parse(Buffer.from(page.data,'base64').toString())
    return Buffer.from(inlineImages(frame)[source.index].data, 'base64')
  } finally { await store.close(turnId) }
}

export function processes(subscriptionId: string, send: (value: PhoneFrame) => void, checklists=false) {
  const records = new Map<string, { recorder: TurnRecorder; complete: boolean }>()
  const trimmed = new Map<string, number>()
  const sent = new Map<string, TurnProcess>()
  let enabled = false
  function publish(turnId: string) {
    if (!enabled) return
    const { recorder, complete } = records.get(turnId)!
    const value = boundProcess(recorder.log.snapshot(complete))
    if (checklists && recorder.checklist?.steps.length) Object.assign(value,{checklist:recorder.checklist})
    if (recorder === live && trimmed.size) {
      value.segments = value.segments.map(s => {
        const cut = s.messageId && trimmed.get(s.messageId)
        return cut && s.start ? {...s, start:Math.max(0,s.start-cut)} : s
      })
    }
    const old = sent.get(turnId)
    let from = 0
    if (old) {
      while (from < value.segments.length && JSON.stringify(old.segments[from]) === JSON.stringify(value.segments[from])) from++
      if (from === value.segments.length && JSON.stringify(old) === JSON.stringify(value)) return
    }
    if (recorder === live) sent.set(turnId, value)
    else sent.delete(turnId)
    const text = JSON.stringify(from ? { ...value, from, segments: value.segments.slice(from) } : value)
    for (let offset = 0; offset < text.length; offset += 6000)
      send({ type:'phone.item', subscriptionId, ref:'process/' + turnId, text:text.slice(offset,offset+6000), offset, more:offset+6000 < text.length })
  }
  let live: TurnRecorder | undefined
  let timer: NodeJS.Timeout | undefined
  return {
    trimmed,
    stop() { clearTimeout(timer); timer = undefined },
    get enabled() { return enabled },
    declare() {
      enabled = true
      for (const id of records.keys()) publish(id)
    },
    update(turnId: string, recorder: TurnRecorder) {
      live = recorder
      records.set(turnId, { recorder, complete: false })
      if (enabled) timer ??= setTimeout(() => { timer = undefined; publish(turnId) }, 50)
    },
    finish(turnId: string, recorder: TurnRecorder, complete: boolean) {
      if (live && records.get(turnId)?.recorder === live) {
        clearTimeout(timer)
        timer = undefined
        live = undefined
      }
      records.set(turnId, {recorder, complete})
      publish(turnId)
    },
    get(turnId: string) { return enabled ? records.get(turnId)?.recorder : undefined },
  }
}
