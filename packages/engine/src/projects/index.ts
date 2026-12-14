import { lstat, mkdir, rename } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import type { Command } from '@clef/contracts'
import type { Change, State } from '@clef/orchestrator'
import type { Store } from '@clef/store'
import { initProject } from '@clef/workspace'
import { sessionChange, turnChange } from '../session-features/state.ts'

type Project = { projectId: string; name: string }
type Body = Command['body']
export const scratch = (directory: string, attemptId: string) => join(directory, 'scratch', attemptId)
export const temporary = (directory: string, path: string) => dirname(path) === join(directory, 'scratch')

export async function projectNames(store: Store) {
  return (await store.projection('projects'))?.state as Record<string, string | null> ?? {}
}

export async function projects(store: Store, state: State, directory: string) {
  const saved = await projectNames(store)
  const catalog = new Map<string, Project>()
  for (const task of Object.values(state.tasks)) {
    const path = task.worktree?.project ?? task.workspaceId
    if (!temporary(directory, path) && saved[path] !== null) catalog.set(path, { projectId: path, name: basename(path) })
  }
  for (const [projectId, name] of Object.entries(saved)) if (name) catalog.set(projectId, { projectId, name })
  return {
    list: [...catalog.values()],
    set(path: string, name: string | null) {
      return { key: 'projects', state: { ...saved, [path]: name } }
    },
  }
}

export async function addProject(body: Extract<Body, { kind: 'projectAdd' }>) {
  const path = resolve(body.path)
  await mkdir(path, { recursive: true })
  if (body.initGit) await initProject(path)
  return path
}

export async function convert(cwd: string, body: Extract<Body, { kind: 'convertProject' }>) {
  if (body.path && !isAbsolute(body.path)) throw new Error('absolute-path-required')
  if (!body.path && body.name && (body.name !== basename(body.name) || ['.', '..'].includes(body.name))) {
    throw new Error('invalid-project-name')
  }
  const path = resolve(body.path ?? (body.name ? join(dirname(dirname(cwd)), 'projects', body.name) : cwd))
  if (path !== cwd) {
    const exists = await lstat(path).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (exists) throw new Error('project-exists')
    await mkdir(dirname(path), { recursive: true })
  }
  if (body.initGit) await initProject(cwd)
  if (path !== cwd) await rename(cwd, path)
  return path
}

// Forked sessions and earlier attempts share the moved directory. The checkpoint
// object store lives under the engine directory and keeps its original address.
export function relocated(state: State, cwd: string, path: string, checkoutRoot?: string) {
  const changes: Change[] = []
  for (const task of Object.values(state.tasks)) {
    if (task.workspaceId !== cwd) continue
    changes.push({ type: 'taskAdded', task: { ...task, workspaceId: path, checkoutRoot } })
    for (const attempt of Object.values(state.attempts).filter(a => a.taskId === task.taskId)) {
      changes.push({ type: 'attemptChanged', attempt: { ...attempt, artifacts: attempt.artifacts.map(a =>
        a.kind === 'workspace' ? { ...a, ref: path } : a) } })
      changes.push(sessionChange({ ...state.sessions[attempt.sessionId], projectId: path }))
    }
  }
  for (const turn of Object.values(state.turns)) {
    if (turn.workspaceId === cwd) changes.push(turnChange({ ...turn, workspaceId: path }))
  }
  return changes
}
