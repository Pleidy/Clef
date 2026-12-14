import { acknowledge, useNoted } from './list-sync'
import { t } from './language'

export function Acknowledgement({ id }: { id?: string }) {
  const noted = useNoted()
  if (!id) return null
  return <span className="note-action">
    {noted.includes(id) ? <small>✓ {t('已了解','Noted')}</small> :
      <button type="button" title={t('仅关闭这条提醒，保留原始记录和操作', 'Dismiss only this reminder')}
        onClick={e => { e.stopPropagation(); acknowledge(id) }}>{t('已了解','Got it')}</button>}
  </span>
}
