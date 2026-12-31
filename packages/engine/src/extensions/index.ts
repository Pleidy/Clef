import type { PhoneInsights, PhoneQuota } from '@clef/contracts'

import type { EngineExtension } from './control.ts'

export const extensions: (Partial<EngineExtension> & { insights?(directory:string, live:()=>boolean): Promise<PhoneInsights>; quotas?(directory:string,routeId:string,model?:string,driver?:string,detailed?:boolean):Promise<PhoneQuota> })[] = []
import * as connector from './connector/index.ts'; extensions.push(connector)
import * as phone from './phone/main.ts'; extensions.push(phone)
import * as usage from './usage/index.ts'; extensions.push(usage)
import * as modeldial from './modeldial/index.ts'; extensions.push(modeldial)

export async function modelInsights(directory:string, live:()=>boolean) {
  return extensions.find(entry => entry.insights)?.insights?.(directory, live) ?? {}
}

export async function phoneQuota(directory:string,routeId:string,model?:string,driver?:string,detailed?:boolean) {
  return extensions.find(entry=>entry.quotas)?.quotas?.(directory,routeId,model,driver,detailed) ?? []
}
