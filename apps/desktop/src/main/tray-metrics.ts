import { app, nativeImage } from 'electron'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { MetricSnapshot } from '../ports'
import { trayFields } from './meter'

interface NativeMeter { memory():number|null; draw(...values:string[]):Buffer }
function loadNative():NativeMeter|undefined {
  if(process.platform!=='darwin')return
  try {
    const root=app.isPackaged?process.resourcesPath:join(import.meta.dirname,'../native')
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
export function trayImage(s:MetricSnapshot,english:boolean,alarm=false){
  if(!native)return
  const buffer=native.draw(...trayFields(s,english),alarm?'1':'')
  if(!buffer?.length)return
  const icon=nativeImage.createFromBuffer(buffer,{scaleFactor:2})
  if(icon.isEmpty())return
  icon.setTemplateImage(true)
  return icon
}
