import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { digest } from '@clef/orchestrator'
import { buildNumber } from '@clef/product'
import type { TriggerEvent } from '@clef/store'
import { requestInstall } from '@clef/updater/client'
import { verifyInstall } from '@clef/updater/sign'
import { currentApp, sessionPolicy, sessionResult, stageInstall, type TriggerLedger } from './actions.ts'
import { controlServer } from './control.ts'
import { atomicJson, inboxWatcher, readConfig, readRequest } from './files.ts'
import { triggerId, type TriggerRequest, type TriggerConfig } from './schema.ts'

type Install = Awaited<ReturnType<typeof stageInstall>>
const active = (event: TriggerEvent) => event.status === 'pending_approval' || event.status === 'running'

export async function triggerService(data: string, ledger: TriggerLedger) {
  const { store } = ledger
  const root = join(data, 'triggers')
  const inbox = join(root, 'inbox')
  const settings = join(root, 'config.json')
  const handover = join(root, 'install-handover.json')
  const stage = (id: string) => join(root, 'staged', id)
  const pending = (id: string) => join(inbox, '.' + id + '.pending')
  for (const name of ['inbox', 'outbox', 'staged', 'processed', 'failed']) {
    await mkdir(join(root, name), { recursive: true, mode: 0o700 })
  }
  let config = await readConfig(settings)
  let draining = false
  let tail = Promise.resolve()
  function enqueue<T>(work: () => Promise<T>) {
    const task = tail.then(work)
    tail = task.then(() => {}, error => console.error(error))
    return task
  }
  const timers = new Map<string, NodeJS.Timeout>()
  const sent: number[] = []
  const watcher = inboxWatcher(inbox, () => {
    enqueue(scan)
    return tail
  })
  const control = await controlServer(data, call => enqueue<unknown>(async () => {
    switch (call.op) {
      case 'config.get': return readConfig(settings)
      case 'config.set':
        await atomicJson(settings, call.config)
        config = call.config
        if (config.enabled && !draining) watcher.start()
        else watcher.stop()
        return config
      case 'events.list': return store.triggerEvents()
      case 'events.decide': return decide(call.triggerId, call.revision, call.decision)
    }
  }))

  async function receipt(e: TriggerEvent, conflict = false) {
    const { id, action, source, status, decision, decidedBy, decidedAt, updatedAt, result, error } = e
    await atomicJson(join(root, 'outbox', id + '.result.json'), {
      version: 1, id, action, source, status: conflict ? 'conflict' : status, decision, decidedBy,
      startedAt: ['running', 'succeeded', 'failed'].includes(status) ? decidedAt : null,
      finishedAt: active(e) && !conflict ? null : updatedAt, result, error,
    })
  }

  async function publish(e: TriggerEvent) {
    await receipt(e)
    if (e.status === 'pending_approval') {
      timers.set(e.id, setTimeout(() => { void enqueue(() => decide(e.id, e.revision, 'expire')) }, e.expiresAt - Date.now()))
    } else {
      clearTimeout(timers.get(e.id))
      timers.delete(e.id)
    }
    if (!active(e)) {
      if (existsSync(pending(e.id))) await rename(pending(e.id), join(root, e.status === 'succeeded' ? 'processed' : 'failed', e.id + '.json'))
      if (e.action === 'app.install_local') await rm(stage(e.id), { recursive: true, force: true })
    }
    control.publish(e.status === 'pending_approval' ? { type: 'pending', event: e } : { type: 'changed' })
    return e
  }

  async function finish(e: TriggerEvent, result: unknown, error: string | null = null) {
    const done: TriggerEvent = { ...e, status: error ? 'failed' : 'succeeded', result, error, updatedAt: Date.now() }
    await store.updateTrigger(done, 'running')
    return publish(done)
  }

  async function execute(e: TriggerEvent) {
    const request = { action: e.action, payload: e.payload } as TriggerRequest
    let result: unknown = null
    try {
      if (request.action === 'app.install_local') {
        const { mode, cdHash } = e.summary as Install
        const reply = await requestInstall(data, join(stage(e.id), 'Clef.app'), { triggerId: e.id, mode, cdHash })
        if (reply === 'accepted') return e
        throw Error('busy')
      }
      if (request.action === 'session.start') {
        result = await sessionResult(ledger, e.id, { ...request.payload, cwd: e.summary!.cwd as string })
      } else {
        sent.push(Date.now())
        control.publish({ type: 'notify', ...request.payload })
      }
    } catch (error) { return finish(e, e.result, (error as Error).message) }
    return finish(e, result)
  }

  async function evaluate(e: TriggerEvent, current: TriggerConfig, approved: boolean) {
    const request = { action: e.action, payload: e.payload } as TriggerRequest
    try {
      if (!current.enabled) throw Error('事件监听已关闭')
      let decision = current.actions[e.action]
      if (request.action === 'app.install_local') {
        if (!approved) e.summary = await stageInstall(request.payload.appPath, stage(e.id))
        else {
          const { mode, cdHash } = e.summary as Install
          const info = await verifyInstall(currentApp, join(stage(e.id), 'Clef.app'), mode)
          if (info.cdHash !== cdHash) throw Error('暂存签名已变化')
        }
      } else if (request.action === 'session.start') {
        const policy = await sessionPolicy(request.payload, current)
        if (approved && e.summary!.cwd !== policy.cwd) throw Error('工作目录已变化')
        e.summary = { ...request.payload, cwd: policy.cwd }
        decision = policy.decision
      } else {
        while (sent.length && sent[0] <= Date.now() - 60000) sent.shift()
        if (sent.length >= 10) throw Error('通知超过每分钟 10 条')
        e.summary = request.payload
      }
      if (!approved) e.decision = decision
      if (decision === 'deny') throw Error('策略拒绝')
      e.status = approved || decision === 'auto' ? 'running' : 'pending_approval'
    } catch (error) {
      e.status = 'denied'
      e.error = (error as Error).message
    }
  }

  async function transition(e: TriggerEvent, choice?: 'approve' | 'reject' | 'expire') {
    if (e.expiresAt <= Date.now() || choice === 'expire') e.status = 'expired'
    else if (choice === 'reject') e.status = 'rejected'
    else await evaluate(e, choice ? await readConfig(settings) : config, !!choice)
    e.updatedAt = Date.now()
    if (e.expiresAt <= e.updatedAt) e.status = 'expired'
    if (e.status !== 'pending_approval') {
      e.decidedAt = e.updatedAt
      e.decidedBy = choice && e.status !== 'expired' ? 'desktop' : 'policy'
    }
    if (e.status === 'running' && e.action === 'app.install_local') {
      const { buildNumber, cdHash } = e.summary as Install
      e.result = { buildNumber, cdHash }
    }
    if (!choice) {
      await store.insertTrigger(e)
      await rename(join(inbox, e.id + '.json'), pending(e.id))
    } else if (!await store.updateTrigger(e, 'pending_approval')) return store.trigger(e.id)
    await publish(e)
    return e.status === 'running' ? execute(e) : e
  }

  async function decide(id: string, revision: number, choice: 'approve' | 'reject' | 'expire') {
    const event = await store.trigger(id)
    if (draining || event?.status !== 'pending_approval' || event.revision !== revision) return event
    return transition(event, choice)
  }

  async function processFile(name: string) {
    const path = join(inbox, name)
    let request
    try { request = await readRequest(path) }
    catch (error) {
      const id = name.slice(0, -5)
      if (triggerId.safeParse(id).success) await atomicJson(join(root, 'outbox', id + '.result.json'), {
        version: 1, id, action: null, source: null, status: 'denied', decision: 'deny', decidedBy: 'policy',
        startedAt: null, finishedAt: Date.now(), result: null, error: (error as Error).message,
      })
      await rename(path, join(root, 'failed', name))
      return
    }
    const { id, source, action, payload, createdAt, ttlSec } = request
    const event: TriggerEvent = {
      id, source, action, payload, requestDigest: digest(request), createdAt, expiresAt: createdAt + ttlSec * 1000,
      status: 'denied', decision: 'deny', revision: 1, summary: null, result: null, error: null,
      decidedAt: null, decidedBy: null, updatedAt: Date.now(),
    }
    const prior = await store.trigger(id)
    if (!prior) return transition(event)
    const conflict = prior.requestDigest !== event.requestDigest
    await receipt(conflict ? event : prior, conflict)
    await rename(path, join(root, conflict || (!active(prior) && prior.status !== 'succeeded') ? 'failed' : 'processed', name))
  }

  async function scan() {
    for (const name of await readdir(inbox)) {
      if (draining || !config.enabled) break
      if (!name.startsWith('.') && name.endsWith('.json')) await processFile(name).catch(error => console.error(error))
    }
  }

  async function reconcile(e: TriggerEvent) {
    if (e.action === 'app.install_local') {
      const record = existsSync(handover) ? JSON.parse(await readFile(handover, 'utf8')) : undefined
      const matches = record?.triggerId === e.id
      const error = matches && record.error || (e.summary?.buildNumber === buildNumber ? null : '无法确认安装结果')
      await finish(e, e.result, error)
      if (matches) await rm(handover)
    } else if (e.action === 'session.start') {
      const result = await sessionResult(ledger, e.id).catch(() => null)
      await finish(e, result, result ? null : '无法确认会话派发结果')
    } else await finish(e, null, '无法确认通知结果')
  }

  await enqueue(async () => {
    for (const event of await store.triggerEvents(true)) {
      if (event.status === 'running') await reconcile(event)
      else if (event.expiresAt <= Date.now()) await transition(event, 'expire')
      else await publish(event)
    }
    if (config.enabled) watcher.start()
  })

  function drain() {
    draining = true
    watcher.stop()
    return tail
  }
  return {
    drain,
    handover: () => enqueue(async () => {
      const { triggerId } = JSON.parse(await readFile(handover, 'utf8'))
      const event = await store.trigger(triggerId)
      if (event?.action === 'app.install_local' && event.status === 'running') await reconcile(event)
    }),
    async close() {
      await drain()
      for (const timer of timers.values()) clearTimeout(timer)
      await control.close()
    },
  }
}
