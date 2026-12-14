import { useState } from 'react'
import type { AdminResult, FileAction, ProviderAdminCommand } from '@clef/contracts'
import { t } from './language'

export function useTask() {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  async function run(action: () => Promise<string | void>) {
    setMessage('')
    setBusy(true)
    try { setMessage(await action() || '') }
    catch (error) {
      setMessage(error instanceof OperationError ? error.message : t('操作失败，请检查输入和引擎连接。', 'Check the input and engine connection.'))
    } finally { setBusy(false) }
  }
  return { run, busy, message, setMessage }
}
export class OperationError extends Error {}
export async function admin<K extends AdminResult['kind']>(command: ProviderAdminCommand, kind: K) {
  const result = await window.clef.providerAdmin(command)
  if (result.kind === 'error') throw new OperationError(t('请求失败', 'Request failed') + ' · ' + result.code)
  if (result.kind !== kind) throw Error()
  return result as Extract<AdminResult, { kind: K }>
}
export async function perform(action: FileAction) {
  const result = await window.clef.fileAction(action)
  if (result.status === 'rejected') throw new OperationError(t('操作失败', 'Operation failed') + ' · ' + result.reason)
  if (result.status !== 'accepted') throw Error()
  return result.ref
}
