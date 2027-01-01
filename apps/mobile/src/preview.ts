import { requireOptionalNativeModule } from 'expo'
import { toByteArray } from 'base64-js'
import { randomId } from './crypto'
import { proxyCredentials, type ProxyEndpoint } from './proxy'

type ProxyResponse={status:number,headers:Record<string,string>,body:string}
type ProxyOptions={url:string,method:string,headers:Record<string,string>,body?:string,proxy:ProxyEndpoint}
type ProxyEvents={
  proxyStreamChunk:{data:string}
  proxyStreamEnd:ProxyResponse
  proxyStreamError:{error:string}
}
export type ProxyTest={ok:boolean,latencyMs:number,error?:string,status?:number}

export type ShareItem={role:'user'|'assistant',author:string,text:string,time:string}
type Preview={
  proxyRequest(id:string,options:ProxyOptions):Promise<ProxyResponse>
  proxyStreamStart(id:string,options:ProxyOptions):Promise<void>
  proxyCancel(id:string):Promise<void>
  testProxy(proxy:ProxyEndpoint):Promise<ProxyTest>
  addListener<K extends keyof ProxyEvents>(name:K,receive:(event:ProxyEvents[K] & {requestId:string})=>void):{remove():void}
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

const unsupported='请更新 Clef 手机端后使用网络代理'

export async function proxyFetch(route:ProxyEndpoint & {passwordKey:string},url:string,
  {signal,...request}:{method:string,headers:Record<string,string>,body?:string,signal?:AbortSignal},
  feed?:(text:string)=>void,password?:string){
  const module=native()
  if(!module?.proxyRequest)throw Error(unsupported)
  const proxy=await proxyCredentials(route,route.passwordKey==='global'?undefined:password)
  const options={...request,url,proxy}
  const id=randomId()
  const cancel=()=>void module.proxyCancel(id)
  if(signal?.aborted)throw Error('已停止')
  signal?.addEventListener('abort',cancel)
  const listeners:{remove():void}[]=[]
  try{
    const result=feed?await new Promise<ProxyResponse>((resolve,reject)=>{
      const decoder=new TextDecoder()
      listeners.push(
        module.addListener('proxyStreamChunk',event=>{
          if(id!==event.requestId)return
          try{feed(decoder.decode(toByteArray(event.data),{stream:true}))}
          catch(error){cancel();reject(error)}
        }),
        module.addListener('proxyStreamEnd',event=>{
          if(id===event.requestId)resolve(event)
        }),
        module.addListener('proxyStreamError',event=>{
          if(id===event.requestId)reject(Error(event.error))
        }),
      )
      module.proxyStreamStart(id,options).catch(reject)
    }):await module.proxyRequest(id,options)
    return new Response(result.body,{status:result.status,headers:result.headers})
  }finally{
    signal?.removeEventListener('abort',cancel)
    listeners.forEach(l=>l.remove())
  }
}

export const localPreview={
  async testProxy(endpoint:ProxyEndpoint,password?:string){
    const module=native()
    if(!module?.testProxy)throw Error(unsupported)
    return module.testProxy(await proxyCredentials({...endpoint,passwordKey:'global'},password))
  },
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
