import { namespace, dataDirectory, dataVariable, engineSocket } from '@clef/product'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { LOCAL_MIN_VERSION, LOCAL_VERSION, PROTOCOL_VERSION } from '@clef/contracts'

export const localHost = namespace
export const versions = { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION }

export const localVersions = { min: LOCAL_MIN_VERSION, max: LOCAL_VERSION }

// v31 was the last release to put the wire version in these names.
export function legacySockets(path: string) {
  const names: string[] = []
  for (let v = LOCAL_MIN_VERSION; v <= 31; v++) names.push(path.replace(/\.sock$/, `.v${v}.sock`))
  return names
}

export function localSocketPath(directory = process.env[dataVariable] ?? dataDirectory(homedir())) {
  return join(directory, engineSocket)
}

export function desktopSocketPath(directory = process.env[dataVariable] ?? dataDirectory(homedir())) {
  return join(directory, `desktop.v${PROTOCOL_VERSION}.sock`)
}

export function inboxStream(target: NonNullable<import('@clef/contracts').Subscription['inbox']>['target']) {
  if (!target) return 'inbox/all'
  if ('turnId' in target) return 'inbox/turn/' + target.turnId
  if ('attemptId' in target) return 'inbox/attempt/' + target.attemptId
  if ('batchId' in target) return 'inbox/batch/' + target.batchId
  if ('sessionIds' in target) return 'inbox/sessions/' + JSON.stringify(target.sessionIds)
  return 'inbox/run/' + target.runId
}

// Local orchestration keeps the human title and its grouping tags in the task label.
// Plain titles from other clients remain valid.
export type TaskLabel = {
  title?: string; named?: boolean; master_session_id?: string; master_title?: string; master_cwd?: string; run_title?: string
  master_source?: import('@clef/contracts').OrchestrationRun['source']
  workflow_stage?: string; conflict_policy?: string
}
const tag = 'clef:'
function cleanLabel(label: TaskLabel): TaskLabel {
  return Object.fromEntries(Object.entries(label).filter(([, value]) => typeof value !== 'string' || value.trim()))
}
export function taskLabel(label: TaskLabel) {
  const { title, ...tags } = cleanLabel(label)
  return Object.values(tags).some(Boolean) || title?.startsWith(tag) ? tag + JSON.stringify({ title, ...tags }) : title
}
export function readLabel(label?: string): TaskLabel {
  if (label?.startsWith('clef-next:{')) label = tag + label.slice(10)
  if (label?.startsWith(tag + '{')) {
    try { return cleanLabel(JSON.parse(label.slice(tag.length))) } catch { /* plain label */ }
  }
  return cleanLabel({ title: label })
}
