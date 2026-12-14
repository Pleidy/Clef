import { namespace, dataDirectory, dataVariable, engineSocket } from '@clef/product'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { PROTOCOL_VERSION } from '@clef/contracts'

export const localHost = namespace
export const versions = { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION }

export function localSocketPath(directory = process.env[dataVariable] ?? dataDirectory(homedir())) {
  return join(directory, engineSocket(PROTOCOL_VERSION))
}

// Local orchestration keeps the human title and its grouping tags in the task label.
// Plain titles from other clients remain valid.
export type TaskLabel = {
  title?: string; named?: boolean; master_session_id?: string; master_title?: string; master_cwd?: string; run_title?: string
  master_source?: import('@clef/contracts').OrchestrationRun['source']
  workflow_stage?: string; conflict_policy?: string
}
const tag = 'clef:'
export function taskLabel({ title, ...tags }: TaskLabel) {
  return Object.values(tags).some(Boolean) || title?.startsWith(tag) ? tag + JSON.stringify({ title, ...tags }) : title
}
export function readLabel(label?: string): TaskLabel {
  if (label?.startsWith('clef-next:{')) label = tag + label.slice(10)
  if (label?.startsWith(tag + '{')) {
    try { return JSON.parse(label.slice(tag.length)) } catch { /* plain label */ }
  }
  return { title: label }
}
