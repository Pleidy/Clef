import type { ExternalStep } from '@clef/contracts'

export type Checklist = { steps: ExternalStep[]; intro?: string; current?: number }
type Item = {content?: string; step?: string; status: ExternalStep['status'] | 'completed' | 'inProgress'}
type Update = { items?: Item[]; intro?: string; advance?: boolean; done?: number[]; start?: number }

export function planSteps(items: Item[]): ExternalStep[] {
  return items.map(({content,step,status}) => ({title:content ?? step!,
    status:status === 'completed' ? 'done' : status === 'inProgress' ? 'in_progress' : status}))
}

export function bookkeeping(name: string) {
  return name === 'mcp__ccd_turn__update_plan' || name === 'mcp__ccd_turn__wrap_up'
}

export function claudeChecklist() {
  const pending = new Map<string,Update | 'wrap'>()
  let steps: ExternalStep[] = []
  let intro: string | undefined
  let active: number[] = []
  return {
    call(id:string, name:string, input:Update) {
      pending.set(id,name === 'mcp__ccd_turn__wrap_up' ? 'wrap' : input)
    },
    result(id:string, failed:boolean, visible:boolean): Checklist | undefined {
      const edit = pending.get(id)
      if (!edit) return
      pending.delete(id)
      if (failed) return
      // Wrapping changes this turn's display only. Future edits use the original steps.
      if (edit === 'wrap') {
        if (visible && steps.length) return {intro,steps:steps.map(s=>s.status==='in_progress' ? {...s,status:'done'} : s)}
        return
      }
      return this.apply(edit)
    },
    apply(edit:Update): Checklist | undefined {
      if (edit.items) {
        steps = planSteps(edit.items)
        intro = edit.intro
        active = steps.flatMap((s,i)=>s.status==='in_progress' ? [i] : [])
      } else {
        const done = edit.advance ? active.slice(-1) : (edit.done ?? []).map(n=>n-1).filter(i=>steps[i])
        const start = edit.advance ? steps.findIndex(s=>s.status==='pending') : (edit.start ?? 0)-1
        if (!done.length && !steps[start]) return
        active = active.filter(i=>!done.includes(i) && i!==start)
        if (steps[start]) active.push(start)
        steps = steps.map((s,i)=>i===start ? {...s,status:'in_progress'} : done.includes(i) ? {...s,status:'done'} : s)
      }
      return {steps,intro,current:active.at(-1)}
    },
  }
}
