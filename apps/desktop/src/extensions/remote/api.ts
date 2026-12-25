import { useEffect, useState } from 'react'
import type { Permission, RemoteConfig, RemoteStatus } from './types'

const ask=<T=void>(method:string,fields={})=>window.clef.extension<T>('remote',{method,...fields})
export const api={
  remoteStatus:()=>ask<RemoteStatus>('remoteStatus'),
  remoteConfig:(patch:Partial<Pick<RemoteConfig,'qualityPreset'|'stayAwake'>>)=>ask('remoteConfig',{patch}),
  remoteAuthorize:(deviceId:string,allowed:boolean)=>ask('remoteAuthorize',{deviceId,allowed}),
  remoteRequestPermission:(permission?:Permission)=>ask('remoteRequestPermission',{permission}),
  remoteDisconnect:()=>ask('remoteDisconnect'),
  remoteSendFiles:()=>ask('remoteSendFiles'),
  onRemoteStatus:(listener:(status:RemoteStatus)=>void)=>window.clef.onExtension('remote',listener),
}
export function useControl(){
  const [status,set]=useState<RemoteStatus>()
  useEffect(()=>{
    void api.remoteStatus().then(set)
    return api.onRemoteStatus(set)
  },[])
  return status
}
