import type { ComponentType, ReactNode } from 'react'
import type { Route, SettingsPage, TaskRoute } from '../ports'
import type { Manifest } from './manifest'

export interface RendererExtension {
  manifest:Manifest & {id:SettingsPage}
  Icon:ComponentType<{size:number}>
  Page:ComponentType<{open(route:Route):void;visible:boolean}>
  Intro?:ComponentType<{children:ReactNode}>
  Card?:ComponentType
  useEvidence?(route:TaskRoute|undefined, active:boolean):{
    score(model:string,effort?:string):ReactNode
    card(model?:string,effort?:string):ReactNode
  } | undefined
  disconnectWarning?():Promise<string | undefined>
}
export const extensions:RendererExtension[]=[]
import modeldial from './modeldial/renderer'; extensions.push(modeldial)
import report from './report/renderer'; extensions.push(report)
import phone from './phone/renderer'; extensions.push(phone)
import remote from './remote/renderer'; extensions.push(remote)
import usage from './usage/renderer'; extensions.push(usage)
