import { File, Paths } from 'expo-file-system'
import * as SecureStore from 'expo-secure-store'

export type ProxyEndpoint={
  protocol:'http'|'socks5',host:string,port:number,username?:string,hasPassword?:boolean
}
export type GlobalProxy=ProxyEndpoint & {enabled:boolean}
export type ServiceProxy={proxyMode?:'global'|'direct'|'custom',customProxy?:ProxyEndpoint}
export const emptyProxy:ProxyEndpoint={protocol:'http',host:'',port:0}
export const validProxy=(p:ProxyEndpoint)=>/^[^\s/?#]+$/.test(p.host) && Number.isInteger(p.port) && p.port>0 && p.port<=65535

export function resolveEffectiveProxy(service:ServiceProxy & {id:string},global:GlobalProxy){
  if(service.proxyMode==='direct')return
  const custom=service.proxyMode==='custom'
  const endpoint=custom?service.customProxy:global.enabled?global:undefined
  if(endpoint && validProxy(endpoint))return {...endpoint,passwordKey:custom?service.id:'global'}
}

const file=()=>new File(Paths.document,'proxy-config.json')
let current:GlobalProxy|undefined
export function globalProxy():GlobalProxy{
  if(!current){
    const f=file()
    current=f.exists?JSON.parse(f.textSync()):{...emptyProxy,enabled:false}
  }
  return current!
}

const key=(id:string)=>'clef.proxy.password.'+id
const access={keychainAccessible:SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY}
export const deleteProxyPassword=(id:string)=>SecureStore.deleteItemAsync(key(id),access)

export async function saveProxyPassword(id:string,endpoint:ProxyEndpoint,password?:string){
  if(password===undefined)return endpoint
  if(password)await SecureStore.setItemAsync(key(id),password,access)
  else await deleteProxyPassword(id)
  return {...endpoint,hasPassword:!!password}
}

export async function saveGlobalProxy(proxy:GlobalProxy,password?:string){
  const endpoint=await saveProxyPassword('global',proxy,password)
  current={...endpoint,enabled:proxy.enabled}
  file().writeSync(JSON.stringify(current))
}

export async function proxyCredentials(endpoint:ProxyEndpoint & {passwordKey:string},password?:string){
  const {protocol,host,port,username,hasPassword,passwordKey}=endpoint
  return {protocol,host,port,username,password:password ?? (hasPassword?await SecureStore.getItemAsync(key(passwordKey),access):undefined)}
}
