import type { RelayStatus, PairedDevice } from '@clef/contracts'
import type { PhoneSettings, PairState, ProbeResult } from './types'

const ask=<T>(method:string,fields={})=>window.clef.extension<T>('phone',{method,...fields})
export const api={
  phoneSettings:(address?:string)=>ask<PhoneSettings>('phoneSettings',{address}),
  getSettings:()=>ask<{relayAddress:string}>('getSettings'),
  devices:(action:{kind:'revoke'|'readOnly';deviceId:string})=>ask<PairedDevice[]>('devices',{action}),
  startPair:(address?:string,copied?:boolean)=>ask<string>('startPair',{address,copied}),
  confirmPair:(code:string)=>ask<void>('confirmPair',{code}),
  cancelPair:()=>ask<void>('cancelPair'),
  onPair:(listen:(pair:PairState)=>void)=>window.clef.onExtension<{pair?:PairState}>('phone',({pair})=>{if(pair)listen(pair)}),
  saveRelay:(address:string,password:string)=>ask<void>('saveRelay',{address,password}),
  testRelay:()=>ask<ProbeResult>('testRelay'),
  copyRelayInstructions:()=>ask<void>('copyRelayInstructions'),
  onRelay(listen:(status:RelayStatus)=>void){
    void ask<RelayStatus>('relayStatus').then(status=>{if(status)listen(status)})
    return window.clef.onExtension<{relay?:RelayStatus}>('phone',({relay})=>{if(relay)listen(relay)})
  },
}
