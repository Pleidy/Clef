import { basename } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Command, FeatureProgress, PhoneGitAction, Receipt } from '@clef/contracts'
import { checkout, type Change, type Effect, type State, type Transition } from '@clef/orchestrator'
import type { Commit, Projection, Store } from '@clef/store'
import type { Json } from '@clef/wire'
import { projectNames } from '../projects/index.ts'
import { journal } from './state.ts'

export type Plan = {
  result: Receipt['result']
  next?: Transition
  commit?: Commit
  projections?: Projection[]
  start?: () => void
}
export const reject = (reason: string): Plan => ({ result: { status: 'rejected', reason } })
export const featureRef = () => 'feature/' + randomUUID()
export function item(value: Json, sessionId?: string): Plan {
  const ref = featureRef()
  return { result: { status: 'accepted', state: 'completed', ref, sessionId }, projections: [{ key: ref, state: value }] }
}

export type Update = (state: State) => Change[]
type Result = { progress: FeatureProgress; update?: Update; projections?: Projection[] }
export type Save = (progress: FeatureProgress, update: Update) => Promise<void>
export type Run = (save: Save) => Promise<Result>
type Serial = <T>(fn: () => Promise<T>) => Promise<T>

export function featureJobs(store: Store, read: () => State, now: () => number, serial: Serial,
  apply: (next: Transition) => void, track: (job: Promise<unknown>,sessionId?:string) => void, deleting?:Set<string>) {
  const locks = new Map<string, Promise<void>>()
  const running = new Set<string>()

  function schedule(operationId: string, body: Command['body'] | PhoneGitAction, lock: string | undefined, run: Run): Plan {
    if (lock && locks.has(lock)) return reject('workspace-busy')
    const ref = featureRef()
    const sessionId = 'sessionId' in body && body.sessionId || 'session' in body && body.session || ''
    const commit: Commit = { operationId, content: body, target: sessionId, events: [],
      outbox: [{ id: ref, payload: body }], claimEffectId: ref,
      projections: [{ key: ref, state: { state: 'pending' } }] }

    // Each external step runs after the recorded claim. Serialize only its result,
    // using the current projection so concurrent updates to other sessions survive.
    function record({ progress, update, projections = [] }: Result, done: boolean) {
      return serial(async () => {
        if (deleting?.has(sessionId)) return
        const { commit, next } = journal(read(), randomUUID(), now(), sessionId, update?.(read()) ?? [])
        commit.projections!.push({ key: ref, state: progress }, ...projections)
        if (progress.projectId && (body.kind === 'projectAdd' || body.kind === 'convertProject')) {
          const names = await projectNames(store)
          names[progress.projectId] = body.name ?? basename(progress.projectId)
          commit.projections!.push({ key: 'projects', state: names })
        }
        if (done) commit.confirmEffectId = ref
        await store.commit(commit, 'control')
        if (next.events.length) apply(next)
      })
    }
    async function execute() {
      try {
        let result: Result
        try {
          result = await run((progress, update) => record({ progress, update }, false))
        } catch (error) {
          // Never expose command lines, remote credentials or raw process output.
          const message = (error as Error).message
          const reason = /^[a-z]+(-[a-z]+)*$/.test(message) ? message : body.kind + '-failed'
          result = { progress: { state: reason === 'delivery-unknown' ? 'unknown' : 'failed', reason } }
        }
        await record(result, true)
      } finally {
        running.delete(ref)
        if (lock) locks.delete(lock)
      }
    }
    return {
      result: { status: 'accepted', state: 'pending', ref, sessionId: sessionId || undefined }, commit,
      start() {
        running.add(ref)
        const job = execute()
        if (lock) locks.set(lock, job)
        track(job,sessionId)
      },
    }
  }

  return {
    schedule,
    wait: (path: string) => locks.get(path),
    locked: (path: string) => locks.has(path),
    async before(effect: Effect) {
      const task = read().tasks[read().attempts[effect.attemptId].taskId]
      if (effect.intent.kind === 'start') await Promise.all([locks.get(checkout(task)), locks.get(effect.sessionId)])
      if (effect.intent.kind === 'respond' && 'preview' in effect.intent.response) {
        await Promise.all([locks.get(checkout(task)), locks.get(task.checkoutRoot ?? task.worktree!.project)])
      }
    },
    async read(ref: string) {
      const active = running.has(ref)
      const projection = await store.projection(ref)
      if (!projection) return ''
      const value = projection.state as FeatureProgress
      // A claimed job without a running owner may already have reached the remote.
      if (value.state === 'pending' && !active) return JSON.stringify({ ...value, state: 'unknown' })
      return JSON.stringify(value)
    },
  }
}

export type Jobs = ReturnType<typeof featureJobs>
