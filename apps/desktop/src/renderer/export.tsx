import { useState } from 'react'
import { perform, useTask } from './actions'
import { t } from './language'

export function Export({ sessionId }: { sessionId: string }) {
  const [ref, setRef] = useState<string>()
  const { run, message, busy } = useTask()
  return <fieldset disabled={busy}>
    <form onSubmit={event => {
      event.preventDefault()
      const data = new FormData(event.currentTarget)
      void run(async () => {
        setRef(undefined)
        setRef(await perform({ kind: 'session.export', sessionId,
          format: data.get('format') === 'json' ? 'json' : 'markdown',
          includeTools: data.has('tools'), includeAttachments: data.has('attachments') }))
      })
    }}>
      <p>{t('分享前请检查消息正文、工具输出与附件。含附件的 Markdown 将打包为 ZIP。', 'Review content before sharing. Markdown with attachments is saved as a ZIP.')}</p>
      <div className="row">
        <select aria-label={t('导出格式', 'Format')} name="format"><option value="markdown">Markdown</option><option value="json">JSON</option></select>
        <label><input type="checkbox" name="tools" defaultChecked/>{t('工具记录', 'Tool history')}</label>
        <label><input type="checkbox" name="attachments" defaultChecked/>{t('附件', 'Attachments')}</label>
      </div>
      <div className="row">
        <button className="accent">{t('导出会话', 'Export session')}</button>
        {ref && <button type="button" onClick={() => run(async () => { await perform({ kind: 'export.reveal', ref }) })}>
          {t('在访达中显示', 'Show in Finder')}</button>}
      </div>
      {ref && <code className="saved">{ref}</code>}
    </form>
    <output>{message}</output>
  </fieldset>
}
