import { requireOptionalNativeModule } from 'expo'

export type ShareItem={role:'user'|'assistant',author:string,text:string,time:string}
type Preview={
  requestNotificationPermission():Promise<boolean>
  scheduleNotification(id:string,title:string,body:string,url:string|null):Promise<void>
  biometricAvailable():'faceid'|'touchid'|'none'
  authenticate(reason:string):Promise<boolean>
  renderShareImage(title:string,subtitle:string,items:ShareItem[],dark:boolean):Promise<string>
  open(uri:string,share:boolean):Promise<boolean>
  speak(text:string,language:string|null):Promise<void>
  stopSpeaking():Promise<void>
  isSpeaking():Promise<boolean>
}

function native(){
  try{return requireOptionalNativeModule<Preview>('ClefPreview')}catch{return null}
}

export const localPreview={
  biometricAvailable:()=>native()?.biometricAvailable?.() ?? 'none',
  authenticate:async(reason:string)=>await native()?.authenticate?.(reason) ?? false,
  requestNotificationPermission:async()=>await native()?.requestNotificationPermission?.() ?? false,
  scheduleNotification:async(id:string,title:string,body:string,url?:string)=>{
    await native()?.scheduleNotification?.(id,title,body,url ?? null)
  },
  renderShareImage:(title:string,subtitle:string,items:ShareItem[],dark:boolean)=>
    native()?.renderShareImage?.(title,subtitle,items,dark),
  async share(uri?:string){
    if(!uri || !await native()?.open?.(uri,true))throw Error('无法打开分享面板')
  },
  speak:async(text:string,language?:string)=>native()?.speak?.(text,language ?? null),
  stopSpeaking:async()=>native()?.stopSpeaking?.(),
  isSpeaking:async()=>await native()?.isSpeaking?.() ?? false,
}
