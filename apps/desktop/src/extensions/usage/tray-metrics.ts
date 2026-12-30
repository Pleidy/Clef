import { app, nativeImage } from 'electron'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { MetricSnapshot } from './types'
import { trayFields, type trayFlags } from './meter'

interface NativeMeter { memory():number|null; draw(...values:string[]):Buffer }
function loadNative():NativeMeter|undefined {
  if(process.platform!=='darwin')return
  try {
    const root=app.isPackaged?process.resourcesPath:join(app.getAppPath(),'out/native')
    return createRequire(import.meta.url)(join(root,'metrics.node'))
  }catch{ console.warn('Clef menu bar module unavailable') }
}
const native=loadNative()
export function systemMemory(){
  const value=native?.memory()
  if(value!=null)return value
  if(typeof process.getSystemMemoryInfo!=='function')return null
  const {total,free,fileBacked,purgeable}=process.getSystemMemoryInfo()
  if(!total||fileBacked==null)return null
  return Math.max(0,Math.round(100*(1-(free+fileBacked+(purgeable??0))/total)))
}
export function trayImage(s:MetricSnapshot,english:boolean,flags:ReturnType<typeof trayFlags>){
  if(!native)return
  const buffer=native.draw(...trayFields(s,english),...flags)
  if(!buffer?.length)return
  const icon=nativeImage.createFromBuffer(buffer,{scaleFactor:2})
  if(icon.isEmpty())return
  if(!flags[2]&&!flags[3])icon.setTemplateImage(true)
  return icon
}
