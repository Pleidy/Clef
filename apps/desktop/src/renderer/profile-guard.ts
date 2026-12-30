import { confirmModal } from './confirm-dialog'
import { t } from './language'

export async function canLeaveProfile(): Promise<boolean> {
  return !document.querySelector('.prefs-dialog [data-dirty=true]') || confirmModal({
    title: t('配置尚未保存，放弃修改吗？', 'Discard unsaved changes?'),
    confirmLabel: t('放弃修改', 'Discard'), tone: 'danger',
  })
}
