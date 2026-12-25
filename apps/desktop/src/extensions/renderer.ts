import type { ComponentType, ReactNode } from 'react'
import type { Route, SettingsPage, TaskRoute } from '../ports'
import type { UsageReport } from '@clef/contracts'
import type { AdditionalUsage } from '../renderer/home/usage-summary'
import type { Manifest } from './manifest'

export interface RendererExtension {
  manifest:Manifest & {id:SettingsPage}
  Icon:ComponentType<{size:number}>
  Page:ComponentType<{open(route:Route):void;visible:boolean}>
  Intro?:ComponentType<{children:ReactNode}>
  Card?:ComponentType
  useTray?(enabled:boolean,cards:ReactNode):{running?:number;top:ReactNode;bottom:ReactNode}
  useOverview?(enabled:boolean,visible:boolean,report:UsageReport|undefined,navigate:(route:Route)=>void):{
    title:string;label:string;records:Iterable<AdditionalUsage>;quotas:ReactNode;refresh():void
  } | undefined
  disableMessage?():string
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
