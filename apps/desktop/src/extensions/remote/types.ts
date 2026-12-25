import type { PairedDevice } from '@clef/contracts'
declare module '../../ports' {
  interface Settings { remoteControl?: RemoteConfig }
}
export type RemoteConfig = { enabled?:boolean; allowedDevices:string[]; port?:number; stayAwake:boolean; qualityPreset:'auto'|'high'|'balanced'|'saver' }
export type Permission = 'accessibility'|'screen'|'speech'
export type RemoteStatus = {
  telemetry?:{stage?:string;codec?:string;fps:number;rtt:number;route:string;transfer?:number}
  config:RemoteConfig; devices:PairedDevice[]; browserDevices:string[]; permissions?:Record<Permission,boolean>
  active?:string; canSendFiles?:boolean; listening:boolean; error?:string
}
