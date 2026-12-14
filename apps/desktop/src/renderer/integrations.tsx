import { useEffect, useState } from 'react'
import type { AdminResult, Driver } from '@clef/contracts'
import { admin, useTask } from './actions'
import { names } from './models'
import { t } from './language'

declare const __PRODUCT_NAME__: string

type Preview = Extract<AdminResult, { kind: 'preview' }> & { driver: Driver; enabled: boolean }

export default function Integrations() {
  const [targets, set] = useState<Extract<AdminResult, { kind: 'integrations' }>['targets']>([])
  const [preview, show] = useState<Preview>()
  const [undo, setUndo] = useState<Record<string, string>>(() => JSON.parse(localStorage.integrationUndo ?? '{}'))
  const { busy, message, run } = useTask()
  async function refresh() { set((await admin({ kind: 'integrations' }, 'integrations')).targets) }
  useEffect(() => { void run(refresh) }, [])
  function remember(driver: Driver, id?: string | null) {
    const next = { ...undo }
    if (id) next[driver] = id
    else delete next[driver]
    localStorage.integrationUndo = JSON.stringify(next)
    setUndo(next)
  }
  const labels = { add: t('新增', 'Add'), remove: t('移除', 'Remove'), conflict: t('冲突', 'Conflict'), unchanged: t('不变', 'Unchanged') }
  return <fieldset disabled={busy}>
    <p>{__PRODUCT_NAME__} MCP · {t('预览将列出执行端配置、技能与扩展的变更。应用后请重新打开执行端。', 'Preview changes to provider settings, skills and extensions. Restart the provider after applying.')}</p>
    {targets.map(({ driver, mcp, skill, statusLine, extension }) => <section key={driver}>
      <div className="row"><strong>{names[driver]}</strong>
        <span className={mcp ? 'completed' : ''}>{[mcp && 'MCP', skill && t('技能', 'Skill'), statusLine && t('状态栏', 'Status line'),
          extension && t('扩展', 'Extension')].filter(Boolean).join(' · ') || t('未启用', 'Off')}</span>
        <span className="stretch"/>
        {undo[driver] && <button onClick={() => run(async () => {
          await admin({ kind: 'undo', transactionId: undo[driver] }, 'applied')
          remember(driver)
          show(undefined)
          await refresh()
          return t('已撤销变更。', 'Changes undone.')
        })}>{t('撤销变更', 'Undo changes')}</button>}
        <button onClick={() => run(async () => {
          const enabled = !mcp
          show({ ...await admin({ kind: 'preview', driver, enabled }, 'preview'), driver, enabled })
        })}>{mcp ? t('预览移除', 'Preview removal') : t('预览接入', 'Preview setup')}</button>
      </div>
      {preview?.driver === driver && <div className="inset">
        {preview.changes.map((c, i) => <div key={i} className="row entry"><span className={c.action === 'conflict' ? 'failed' : 'completed'}>
          {labels[c.action]} · {c.entry}</span><code>{c.path}</code></div>)}
        <div className="row"><button className="accent" onClick={() => run(async () => {
          const result = await admin({ kind: 'apply', driver, enabled: preview.enabled, revision: preview.revision }, 'applied')
          if (result.transactionId) remember(driver, result.transactionId)
          show(undefined)
          await refresh()
          return result.transactionId ? t('已应用，请重新打开执行端。', 'Applied. Restart the provider.') : t('没有变更。', 'No changes.')
        })}>{t('应用变更', 'Apply changes')}</button>
          <button onClick={() => show(undefined)}>{t('取消', 'Cancel')}</button></div>
      </div>}
    </section>)}
    <output>{message}</output>
  </fieldset>
}
