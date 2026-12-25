import { lazy } from 'react'
import { Smartphone } from '@clef/desktop-ui'
import { t } from '../../renderer/language'
import { phoneLabel } from '../../renderer/phone-label'
import type { RendererExtension } from '../renderer'
import { manifest } from './manifest'

const Phone=lazy(()=>import('../../renderer/phone-settings'))
export default {
  manifest, Icon:Smartphone,
  Page:({visible,open})=><Phone visible={visible} remote={()=>open({panel:'settings',settingsPage:'remote'})}/>,
  async disconnectWarning() {
    const {active,devices}=await window.clef.remoteStatus()
    if(!active)return
    const name=phoneLabel(active,devices.find(d=>d.deviceId===active)?.name ?? t('手机','Phone'))
    return t('「'+name+'」正在控制这台电脑，停用后会立即断开。',name+' is controlling this Mac. Disabling will end the connection immediately.')
  },
} satisfies RendererExtension
