import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmod, copyFile, mkdir, realpath } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { verifyInstall, type InstallMode } from '@clef/updater/sign'
import { taskLabel } from '@clef/wire'
import type { openLedger } from '../ledger.ts'
import type { TriggerConfig, TriggerRequest } from './schema.ts'

export type TriggerLedger = Pick<Awaited<ReturnType<typeof openLedger>>, 'store' | 'serial' | 'command' | 'lookup'>
type Session = Extract<TriggerRequest, { action: 'session.start' }>['payload']
const by = { source: 'mac', name: 'trigger' } as const

export async function sessionPolicy(payload: Session, config: TriggerConfig) {
  const { allowedCwds, allowedProviders, allowedModelProfiles, maxPermissionMode } = config.sessionStart
  const { provider, permissionMode, modelProfile } = payload
  if (provider === 'gemini' && permissionMode === 'read-only') throw Error('permission-unsupported')
  const cwd = await realpath(payload.cwd)
  const roots = await Promise.all(allowedCwds.map(path => realpath(path)))
  if (!roots.some(root => {
    const path = relative(root, cwd)
    return path !== '..' && !path.startsWith('../')
  })) throw Error('工作目录不在允许范围内')
  if (!allowedProviders.includes(provider) || (allowedModelProfiles && !allowedModelProfiles.includes(modelProfile ?? 'default'))) {
    throw Error('执行端或模型配置未获授权')
  }
  const policy = config.actions['session.start']
  if (permissionMode === 'full-access' && maxPermissionMode === 'read-only') throw Error('仅允许只读会话')
  return { cwd, decision: permissionMode === 'full-access' && policy === 'auto' ? 'confirm' as const : policy }
}

export async function sessionResult(ledger: TriggerLedger, id: string, payload?: Session) {
  const operationId = 'trigger:' + id
  const receipt = await ledger.serial(async () => {
    const prior = await ledger.lookup(operationId, by)
    if (prior || !payload) return prior
    const { cwd, provider, modelProfile, permissionMode, prompt, masterSessionId, masterTitle, masterCwd, masterSource } = payload
    return ledger.command({ type: 'command', operationId, body: {
      kind: 'dispatch', runId: 'run/' + randomUUID(), taskId: 'task/' + randomUUID(), projectId: cwd, prompt,
      execution: { routeId: provider, profile: modelProfile, permissionMode },
      label: taskLabel({ title: prompt.trim().slice(0, 48), master_session_id: masterSessionId,
        master_title: masterTitle, master_cwd: masterCwd, master_source: masterSource }),
    } }, by)
  })
  if (!receipt || receipt.type !== 'receipt') throw Error('无法确认会话派发结果')
  if (receipt.result.status !== 'accepted') throw Error(receipt.result.status === 'rejected' ? receipt.result.reason : '派发失败')
  return receipt.result
}

// The packaged writer runs at Clef.app/Contents/Resources/clefd/index.js.
export const currentApp = resolve(import.meta.filename, '../../../..')

export async function stageInstall(source: string, dir: string) {
  await mkdir(dir, { mode: 0o700 })
  const app = join(dir, 'Clef.app')
  await promisify(execFile)('/usr/bin/ditto', [resolve(source), app])
  let mode: InstallMode = 'signed'
  try {
    await copyFile(source + '.sig', app + '.sig')
    await chmod(app + '.sig', 0o600)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    mode = 'localVerified'
  }
  return verifyInstall(currentApp, app, mode)
}
