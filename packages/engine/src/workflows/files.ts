import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { workflowSchema, type WorkflowPreset } from './schema.ts'

export async function readConfig(path: string) {
  return existsSync(path) ? workflowSchema.array().parse(JSON.parse(await readFile(path, 'utf8'))) : []
}

export async function writeConfig(path: string, workflows: WorkflowPreset[]) {
  const tmp = path + '.' + randomUUID() + '.tmp'
  await writeFile(tmp, JSON.stringify(workflows), { mode: 0o600 })
  await rename(tmp, path)
}
