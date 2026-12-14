import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { Command, FileAction, Receipt } from '@clef/contracts'
import { exportSession, type Transcript } from '@clef/export'
import type { State } from '@clef/orchestrator'
import type { Commit, Store } from '@clef/store'
import { history } from '../session-features/state.ts'
import { readLabel } from '@clef/wire'
import { toolSteps } from './tools.ts'

export function linkAttachments(commit: Commit, body: Command['body'], result: Receipt['result']) {
  if (result.status === 'accepted' && result.turnId && 'attachments' in body && body.attachments?.length) {
    commit.projections ??= []
    commit.projections.push({ key: 'attachments/' + result.turnId, state: body.attachments })
  }
}

export async function saveAttachment(directory: string, name: string, data: string) {
  if (name !== basename(name) || name === '.' || name === '..') throw new Error('invalid-attachment')
  const id = randomUUID()
  const folder = join(directory, 'attachments', id)
  await mkdir(folder, { mode: 0o700 })
  await writeFile(join(folder, name), Buffer.from(data, 'base64'), { mode: 0o600 })
  return join(id, name)
}

type Export = Extract<FileAction, { kind: 'session.export' }>

export async function transcript(directory: string, state: State, store: Store,
  { sessionId, format, includeTools = true, includeAttachments = true, destination }: Export) {
  const session = state.sessions[sessionId]
  if (!session) throw new Error('unknown-session')
  const turns: Transcript['turns'] = []
  for (const turn of history(state, sessionId)) {
    const { turnId, startedAt, endedAt, input, outcome } = turn
    const record: Transcript['turns'][number] = { turnId, startedAt, endedAt, status: outcome?.work ?? turn.status,
      prompt: input, steers: turn.steers?.map(({ messageId, prompt }) => ({ messageId, prompt })),
      reply: outcome?.summary ?? turn.interruptionReason, exchanges: [] }
    for (const decision of Object.values(state.decisions)) {
      if (decision.turnId !== turnId || !['question', 'form'].includes(decision.request.kind)) continue
      const response = decision.resolution?.response
      const answer = response?.kind === 'answer' ? response.text :
        response?.kind === 'form' ? JSON.stringify(response.values) : undefined
      record.exchanges.push({ question: decision.request.prompt, answer })
    }
    if (includeTools) record.tools = await toolSteps(directory, turnId)
    if (includeAttachments) {
      const ref = await store.projection('attachments/' + turnId)
      record.attachments = (ref?.state ?? []) as string[]
    }
    turns.push(record)
  }
  const extension = format === 'json' ? '.json' : turns.some(turn => turn.attachments?.length) ? '.zip' : '.md'
  const folder = join(directory, 'exports')
  if (!destination) await mkdir(folder, { recursive: true })
  const path = destination ?? join(folder, randomUUID() + extension)
  const title = readLabel(session.name).title || session.execution?.routeId || sessionId
  return exportSession({ sessionId, title, provider: session.execution?.routeId, turns },
    join(directory, 'attachments'), path, format)
}
