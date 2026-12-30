import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { workflowSchema, type WorkflowPreset } from './schema.ts'

export async function readConfig(path: string) {
  if (!existsSync(path)) return []
  // Previously the editor labelled both of these modes as explicitly read-only.
  // Preserve that choice in memory, without rewriting files on app launch.
  const saved = JSON.parse(await readFile(path, 'utf8'))
  for (const workflow of saved) for (const step of workflow.steps) {
    if (step.actor === 'cli' && step.readOnly === undefined && ['analysis','review'].includes(step.mode))
      step.readOnly = true
  }
  return workflowSchema.array().parse(saved)
}

export async function writeConfig(path: string, workflows: WorkflowPreset[]) {
  const tmp = path + '.' + randomUUID() + '.tmp'
  await writeFile(tmp, JSON.stringify(workflows), { mode: 0o600 })
  await rename(tmp, path)
}
