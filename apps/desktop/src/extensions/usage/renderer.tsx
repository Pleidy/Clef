import { lazy } from 'react'
import { Gauge } from '@clef/desktop-ui'
import { t } from '../../renderer/language'
import { useOverview } from './overview'
import { useTray } from './monitor'
import { manifest } from './manifest'

export default {manifest,Icon:Gauge,Page:lazy(()=>import('./usage')),useTray,useOverview,
  disableMessage:()=>t('停用后，悬浮窗和菜单栏数字将消失。用量记录和上报配置会保留。',
    'The floating gauge and menu bar statistics will disappear. Your usage history and reporting settings will be kept.'),
}
