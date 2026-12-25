import { lazy } from 'react'
import { Smartphone } from '@clef/desktop-ui'
import { t } from '../../renderer/language'
import { phoneLabel,phoneNote } from './phone-label'
import type { RendererExtension } from '../renderer'
import { manifest } from './manifest'

const Phone=lazy(()=>import('./phone-settings'))
export default {
  manifest, Icon:Smartphone, Page:Phone, connectivity:true,
  provide:{phoneLabel,phoneNote},
  async disconnectWarning(){
    const count=await window.clef.extension<number>('phone',{method:'connected'})
    if(count)return t((count===2?'两台手机都':'已连接的手机')+'将收不到会话和审批。','Connected phones will stop receiving sessions and approvals. ')
  },
  disableMessage:()=>t('配对和密钥会保留，重新启用后无需再次配对。','Pairings and keys will be kept. You won’t need to pair again.'),
  clearMessage(count){
    const devices=count===2?'两台手机':count?count+' 台手机':'手机'
    return t('将删除'+devices+'的配对记录和备注，以及这台电脑上的中继配置和相关密钥。\n\n删除后无法恢复。再次连接时需要重新配对。',
      'This deletes phone pairings, notes, relay settings and keys on this Mac.\n\nThis can’t be undone. You’ll need to pair again.')
  },
} satisfies RendererExtension
