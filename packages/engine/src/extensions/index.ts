import type { PhoneInsights } from '@clef/contracts'

import type { EngineExtension } from './control.ts'

export const extensions: (Partial<EngineExtension> & { insights?(directory:string, live:()=>boolean): Promise<PhoneInsights> })[] = []
import * as phone from './phone/main.ts'; extensions.push(phone)
import * as modeldial from './modeldial/index.ts'; extensions.push(modeldial)

export async function modelInsights(directory:string, live:()=>boolean) {
  return extensions.find(entry => entry.insights)?.insights?.(directory, live) ?? {}
}
