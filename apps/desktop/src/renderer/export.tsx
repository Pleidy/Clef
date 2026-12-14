import { useState } from 'react'
import { Button, Download, FileArchive, ShieldCheck } from '@clef/desktop-ui'
import { perform, useTask } from './actions'
import { t } from './language'

export function Export({ sessionId }: { sessionId?: string }) {
  const [ref, setRef] = useState<string>()
  const { run, message, busy } = useTask()
  return <fieldset disabled={busy}>
    <form onSubmit={event => {
      event.preventDefault()
      const data = new FormData(event.currentTarget)
      void run(async () => {
        setRef(undefined)
        setRef(await perform(sessionId ? { kind: 'session.export', sessionId,
          format: data.get('format') === 'json' ? 'json' : 'markdown',
          includeTools: data.has('tools'), includeAttachments: data.has('attachments') } : { kind: 'diagnostics.export' }))
      })
    }}>
      {sessionId ? <>
        <p>{t('分享前请检查消息正文、工具输出与附件。含附件的 Markdown 将打包为 ZIP。', 'Review content before sharing. Markdown with attachments is saved as a ZIP.')}</p>
        <div className="row">
          <select aria-label={t('导出格式', 'Format')} name="format"><option value="markdown">Markdown</option><option value="json">JSON</option></select>
          <label><input type="checkbox" name="tools" defaultChecked/>{t('工具记录', 'Tool history')}</label>
          <label><input type="checkbox" name="attachments" defaultChecked/>{t('附件', 'Attachments')}</label>
        </div>
      </> : <>
        <div className="pref-action">
          <FileArchive size={18}/><div className="stretch"><strong>{t('运行记录', 'Runtime details')}</strong>
            <p>{t('包含版本、资源计数、任务状态和事件顺序。', 'Includes versions, resource counts, task states and event order.')}</p></div>
          <Button type="submit" tone="primary"><Download size={14}/>{t('导出诊断包', 'Export archive')}</Button>
        </div>
        <p className="pref-row export-note"><ShieldCheck size={15}/>{t('不包含消息、项目路径、环境变量或密钥。', 'Excludes messages, project paths, environment variables and keys.')}</p>
      </>}
      <div className="row">
        {sessionId && <button className="accent">{t('导出会话', 'Export session')}</button>}
        {ref && <button type="button" onClick={() => run(async () => { await perform({ kind: 'export.reveal', ref }) })}>
          {t('在访达中显示', 'Show in Finder')}</button>}
      </div>
      {ref && <code className="saved">{ref}</code>}
    </form>
    <output>{message}</output>
  </fieldset>
}
