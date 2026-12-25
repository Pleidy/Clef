import { lazy } from 'react'
import { Monitor, ChevronRight, FolderOpen, StatusDot } from '@clef/desktop-ui'
import { dependencies, type RendererExtension } from '../renderer'
import { t } from '../../renderer/language'
import { manifest } from './manifest'
import { api,useControl } from './api'
import './remote.css'

const Remote=lazy(()=>import('./remote-settings'))
type Labels={phoneLabel(id:string,name:string):string;phoneNote(id:string):string}
export const phoneLabel=(id:string,name:string)=>(dependencies(manifest).phone as Labels).phoneLabel(id,name)
export const phoneNote=(id:string)=>(dependencies(manifest).phone as Labels).phoneNote(id)
export default {
  manifest, Icon:Monitor,
  Page:({open})=><Remote phone={()=>open({panel:'settings',settingsPage:'phone'})}/>,
  enableMessage:()=>t('远程控制需要通过手机与中继连接设备。启用后可继续使用原有配对。','Remote control requires Phone & relay. Your existing pairings will be available.'),
  async disconnectWarning(){
    const {active,devices}=await api.remoteStatus()
    if(!active)return
    const name=phoneNote(active)||devices.find(d=>d.deviceId===active)?.name||t('手机','Phone')
    return t('「'+name+'」正在控制这台电脑，停用后会立即断开。',name+' is controlling this Mac. Disabling will end the connection immediately. ')
  },
  DeviceAction({id,blocked,open}){
    const status=useControl()
    const on=!blocked&&status?.config.allowedDevices.includes(id)
    function remote(){open({panel:'settings',settingsPage:'remote'})}
    return <button className="remote-jump" onClick={remote}>
              <span className={'pref-status pill ' + (on ? 'completed' : 'stopped')}>
                {t('远程控制 · ', 'Remote control · ')}
                {blocked ? t('不可用','Unavailable') : on ? t('已授权','Allowed') : t('未开启','Off')}
              </span><ChevronRight size={14}/>
            </button>
  },
  TrayHeader(){
    const status=useControl()
    const active=status?.active,stats=status?.telemetry
    return active ? <section className="sh-remote">
      <div className="sh-remote-name"><StatusDot state="completed"/>
        <strong className="clip">{t('正在控制 · ','Controlled by ')}{phoneNote(active)||status.devices.find(d=>d.deviceId===active)?.name||t('手机','Phone')}</strong>
      </div>
      <small>{stats ? [stats.route, stats.rtt+' ms', stats.fps+' FPS', stats.transfer === undefined ? '' : stats.transfer+'%'].filter(Boolean).join(' · ') : t('握手成功','Connected')}</small>
      <div className="sh-remote-actions">
        {status.canSendFiles && <button onClick={()=>void api.remoteSendFiles()}><FolderOpen/>{t('传文件','Send files')}</button>}
        <button onClick={()=>void api.remoteDisconnect()}>{t('断开','Disconnect')}</button>
      </div>
    </section>:null
  },
} satisfies RendererExtension
