import { useState } from 'react'
import type { AdminResult, FileAction, ProviderAdminCommand } from '@clef/contracts'
import { t } from './language'

export function exitHint(code: string) {
  switch (code) {
    case 'exit-required':
      return t('请在网络设置中启用出口检查，并填写允许的地区或 IP。', 'Enable exit checks in Network settings and enter an allowed region or IP.')
    case 'exit-blocked':
      return t('当前出口不符合地区或 IP 限制，请检查代理和出口规则。', 'The current exit does not meet the region or IP rules. Check the proxy and exit settings.')
    case 'exit-unavailable':
      return t('无法检测当前出口，请检查网络和代理后重试。', 'Could not verify the current exit. Check the network and proxy, then retry.')
  }
}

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
  if (result.kind === 'error' && result.code==='codex-history-missing')
    throw new OperationError(t('缺少更早的会话记录，仅可查看','Earlier records are missing. This conversation is read-only.'))
  if (result.kind === 'error') throw new OperationError(exitHint(result.code) ?? t('请求失败', 'Request failed') + ' · ' + result.code)
  if (result.kind !== kind) throw Error()
  return result as Extract<AdminResult, { kind: K }>
}
export async function perform(action: FileAction) {
  const result = await window.clef.fileAction(action)
  if (result.status === 'rejected') throw new OperationError(t('操作失败', 'Operation failed') + ' · ' + result.reason)
  if (result.status !== 'accepted') throw Error()
  return result.ref
}
