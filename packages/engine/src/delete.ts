import { sessionTemp } from './provider-admin/index.ts'
import { copyPath } from './provider-admin/copies.ts'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, realpath, rm, rmdir } from 'node:fs/promises'
import { join, dirname, resolve } from 'node:path'
import { settings } from './provider-env/settings.ts'
import { readLabel } from '@clef/wire'
import type { State } from '@clef/orchestrator'
import type { Purge, Store } from '@clef/store'
import { isShadowPath, removeCheckpoints, removeGitCheckpoints, removeWorktree, type Worktree } from '@clef/workspace'
import { checkpointProject, checkpointTurns } from './checkpoints/index.ts'
import { projectNames, scratch, temporary } from './projects/index.ts'
import type { SessionData, TurnData } from './session-features/state.ts'
import type { BatchTurn } from './commands/queries.ts'
import type { preferences } from './preferences.ts'

export function continuation(run: string) {
  const match = /^clef-external\/([^/]+)\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.exec(run)
  if (match) try { return decodeURIComponent(match[1]) } catch { return }
}

export function parentOf(session: SessionData, run: string, parents?: Map<string,string>, aliases?: Map<string,string>) {
  const master = readLabel(session.name).master_session_id
  const parent = continuation(run) ?? session.parentSessionId ?? (master && (parents?.get(master) ?? master))
  return parent && (aliases?.get(parent) ?? parent)
}

export function nativeParents(state: State) {
  const parents = new Map<string,string>()
  for (const s of Object.values(state.sessions) as SessionData[]) {
    if (!(s.forkedFrom && s.forkAt !== undefined) && s.providerSessionId && !state.sessions[s.providerSessionId] &&
      !continuation(state.tasks[state.attempts[s.attemptId].taskId].runId)) parents.set(s.providerSessionId,s.sessionId)
  }
  return parents
}

export function targets(state: State, id: string, external = false, aliases?: Map<string,string>) {
  const ids = new Set<string>()
  const parents = nativeParents(state)
  if (external ? Object.hasOwn(state.sessions,id) || parents.has(id) : !Object.hasOwn(state.sessions,id)) return ids
  if (!external) ids.add(id)
  const belongs = (key?: string) => !!key && (ids.has(key) || external && key === id)
  let before
  do {
    before = ids.size
    for (const a of Object.values(state.attempts)) {
      const s = state.sessions[a.sessionId]
      if (a.archived && ids.has(state.attempts[state.tasks[a.taskId].currentAttemptId].sessionId)) ids.add(a.sessionId)
      if (belongs(parentOf(s,state.tasks[a.taskId].runId,parents,aliases)) || belongs(s.parentSessionId) ||
          belongs(readLabel(s.name).master_session_id)) ids.add(a.sessionId)
    }
  } while (before !== ids.size)
  return ids
}

type Cleanup = { sessions:string[], attempts:string[], turns:string[], commands:string[], attachments:string[],
  trees:Worktree[], scratch:string[], checkpoints?: Record<string,string[]>, git?: Record<string,string[]> }

export function deletion(state: State, ids: Set<string>, directory:string, root:string, gitCheckpointCleanup = false): Purge | undefined {
  const all = Object.values(state.attempts)
  const removed = all.filter(a=>ids.has(a.sessionId))
  const attempts = removed.map(a=>a.attemptId)
  const tasks = new Set(removed.map(a=>a.taskId))
  for (const a of all) if (!ids.has(a.sessionId)) tasks.delete(a.taskId)
  const runs = new Set([...tasks].map(id=>state.tasks[id].runId))
  for (const task of Object.values(state.tasks)) if (!tasks.has(task.taskId)) {
    if (task.dependsOn.some(dep=>tasks.has(dep))) return
    runs.delete(task.runId)
  }
  const turns = new Set<string>()
  const batches: Record<string,string[]> = {}
  const checkpoints: Record<string,string[]> = {}, git: Record<string,string[]> = {}
  const live = gitCheckpointCleanup && checkpointTurns(state)
  for (const id of ids) for (const m of (state.sessions[id] as SessionData).messages ?? []) turns.add(m.messageId)
  for (const t of Object.values(state.turns) as (TurnData & BatchTurn)[]) if (ids.has(t.sessionId)) {
    turns.add(t.turnId)
    if (t.shadow && isShadowPath(directory,t.shadow)) (checkpoints[resolve(t.shadow)] ??= []).push(t.turnId)
    if (live && live.get(t.turnId) !== undefined) {
      const project = checkpointProject(state,t)
      if (project) (git[project] ??= []).push(t.turnId)
    }
    for (const m of t.steers ?? []) turns.add(m.messageId)
    if (t.batchId) batches[t.batchId] = []
  }
  for (const t of Object.values(state.turns) as BatchTurn[]) {
    if (t.batchId && batches[t.batchId] && !ids.has(t.sessionId)) batches[t.batchId].push(t.attemptId)
  }
  const trees = [...tasks].flatMap(id=>state.tasks[id].worktree ?? [])
  const paths = removed.filter(a=>tasks.has(a.taskId) && state.tasks[a.taskId].workspaceId===scratch(directory,a.attemptId)
    && !(state.sessions[a.sessionId] as SessionData).projectId).map(a=>scratch(directory,a.attemptId))
  return { sessions:[...ids], attempts, turns:[...turns], tasks:[...tasks], runs:[...runs], batches,
    effects:Object.keys(state.effects).filter(id=>ids.has(state.effects[id].sessionId)),
    decisions:Object.keys(state.decisions).filter(id=>turns.has(state.decisions[id].turnId)),
    deliveries:state.deliveries.filter(d=>ids.has(d.sessionId)).map(d=>d.deliveryId),
    cleanup:'cleanup/delete-'+randomUUID(), files:{ sessions:[...new Set([...ids,root])], turns:[...turns], attempts, trees, scratch:paths, checkpoints, git } }
}

export function without(state:State, p:Purge, removedOperations:string[]) {
  const omit = <T>(values:Record<string,T>, keys:string[]) => {
    const next = {...values}
    for (const key of keys) delete next[key]
    return next
  }
  const tasks = omit(state.tasks,p.tasks), attempts = omit(state.attempts,p.attempts)
  for (const a of Object.values(attempts)) {
    const task = tasks[a.taskId]
    if (!a.archived && !attempts[state.tasks[a.taskId].currentAttemptId])
      tasks[a.taskId] = {...task,currentAttemptId:a.attemptId}
  }
  const runs = omit(state.runs,p.runs)
  for (const r of Object.values(runs)) runs[r.runId] = {...r,taskIds:r.taskIds.filter(id=>tasks[id])}
  return {...state, tasks, attempts, runs, sessions:omit(state.sessions,p.sessions), turns:omit(state.turns,p.turns),
    decisions:omit(state.decisions,p.decisions), effects:omit(state.effects,p.effects), operations:omit(state.operations,removedOperations),
    queue:state.queue.filter(id=>!p.turns.includes(id)), deliveries:state.deliveries.filter(d=>!p.sessions.includes(d.sessionId))}
}

export async function protectedPaths(directory: string, store: Store, state: State, exceptTask?: string) {
  const paths = [settings(directory).project,...Object.keys(await projectNames(store)),...Object.values(state.tasks).filter(t=>t.taskId!==exceptTask).flatMap(t=>
    [t.workspaceId,t.checkoutRoot,t.worktree?.path,t.worktree?.project]),...Object.values(state.turns).filter(t=>state.attempts[t.attemptId].taskId!==exceptTask).map(t=>t.workspaceId)]
  const canonical = async (path:string) => realpath(path).catch(()=>resolve(path))
  const protectedRoots = await Promise.all([...new Set(paths.filter((p):p is string=>!!p))].map(canonical))
  return async (path:string) => {
    const root = await canonical(path)
    return protectedRoots.some(p=>p===root || p.startsWith(root+'/'))
  }
}

export async function clean(directory:string,store:Store,state:State,prefs:ReturnType<typeof preferences>,
  track: (job: Promise<void>, shadow: string) => void, gitCheckpointCleanup = false) {
  for (const {key,state:raw} of await store.cleanup()) {
    const files = raw as unknown as Cleanup
    const {sessions,turns,attempts} = files
    await store.writeIndex({groups:[...sessions.map(id=>'title/'+id),...turns.map(id=>'turn/'+id)]
      .map(key=>({scope:'sessions',key,stamp:'',rows:[]}))})
    prefs.forget(sessions,turns,attempts)
    for (const id of sessions) await rm(copyPath(directory, id), { force: true })
    const safe = async (path:string) => {
      const info = await lstat(path).catch(e=>{ if (e.code!=='ENOENT') throw e })
      return !info || info.isDirectory()
    }
    for (const id of sessions) {
      const path = sessionTemp(id)
      if (await safe(path)) await rm(path,{recursive:true,force:true})
    }
    for (const [folder,ids] of [['outputs',turns],['commands',files.commands]] as const) {
      if (!await safe(join(directory,folder))) continue
      for (const id of ids) await rm(join(directory,folder,createHash('sha256').update(id).digest('hex')+'.blocks'),{force:true})
    }
    const base = join(directory,'attachments')
    if (await safe(base)) for (const ref of files.attachments) {
      if (!/^[a-f0-9-]{36}(?:\.[a-z0-9]+|\/[^/]+)$/i.test(ref) || /\/\.{1,2}$/.test(ref)) continue
      const path = join(base,ref)
      if (!await safe(dirname(path))) continue
      if (Object.values(state.turns).some(t=>JSON.stringify(t).includes(ref)) ||
          Object.values(state.sessions).some(s=>JSON.stringify(s).includes(ref))) continue
      await rm(path,{force:true})
      if (dirname(path)!==base) await rmdir(dirname(path)).catch(()=>{})
    }
    const shared = await protectedPaths(directory, store, state)
    for (const tree of files.trees) if (!await shared(tree.path) && tree.path!==tree.project)
      await removeWorktree(tree).catch(()=>{}) // Dirty or changed checkouts belong to the user.
    for (const path of files.scratch) if (temporary(directory,path) && !await shared(path) &&
      attempts.some(id=>/^[a-zA-Z0-9_-]+$/.test(id) && scratch(directory,id)===path) &&
      await safe(dirname(path)) && await safe(path)) await rm(path,{recursive:true,force:true})
    for (const [shadow, ids] of Object.entries(files.checkpoints ?? {})) {
      if (isShadowPath(directory,shadow)) track(removeCheckpoints(shadow,ids),shadow)
    }
    const retry: Record<string,string[]> = {}
    if (gitCheckpointCleanup) for (const [project, ids] of Object.entries(files.git ?? {})) {
      try { await removeGitCheckpoints(project, ids) } catch { retry[project] = ids }
    }
    if (Object.keys(retry).length) {
      await store.commit({ operationId:randomUUID(), ephemeral:true, target:key, content:null, events:[],
        projections:[{ key, state:{ sessions:[], turns:[], attempts:[], commands:[], attachments:[], trees:[], scratch:[], git:retry } }] }, 'control')
    } else await store.cleaned(key)
  }
}
