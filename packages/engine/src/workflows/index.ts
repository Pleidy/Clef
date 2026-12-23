import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { controlServer } from './control.ts'
import { readConfig, writeConfig } from './files.ts'
import { builtins } from './schema.ts'

export async function workflowService(data: string) {
  const root = join(data, 'workflows')
  await mkdir(root, { recursive: true, mode: 0o700 })
  const path = join(root, 'config.json')
  let custom = await readConfig(path)
  let tail = Promise.resolve()
  const control = await controlServer(data, async call => {
    if (call.op === 'list' || call.op === 'get') {
      const all = [...builtins, ...custom]
      if (call.op === 'list') return all.filter(w => (!call.id || w.id === call.id) && (!call.name || w.name === call.name))
      const workflow = all.find(w => w.id === call.id) ?? all.find(w => w.name === call.name)
      if (!workflow) throw Error('未找到工作流')
      return workflow
    }
    const task = tail.then(async () => {
      const saved = call.op === 'save' ? { ...call.workflow, builtin: false, updatedAt: Date.now() } : undefined
      const id = call.op === 'delete' ? call.id : call.workflow.id
      const next = custom.filter(w => w.id !== id)
      if (saved) next.push(saved)
      await writeConfig(path, next)
      custom = next
      control.publish()
      return saved
    })
    tail = task.then(() => {}, () => {})
    return task
  })
  return {
    async close() {
      await control.close()
      await tail
    },
  }
}
