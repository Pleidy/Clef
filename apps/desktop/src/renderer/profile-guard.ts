import { t } from './language'

export function canLeaveProfile() {
  return !document.querySelector('.prefs-dialog form[data-dirty=true]') ||
    window.confirm(t('配置尚未保存，放弃修改吗？','Discard unsaved profile changes?'))
}
