import type { PhoneInsights } from '@clef/contracts'

const extensions: { insights?(directory:string, live:()=>boolean): Promise<PhoneInsights> }[] = []
import * as modeldial from './modeldial/index.ts'; extensions.push(modeldial)

export async function modelInsights(directory:string, live:()=>boolean) {
  return extensions.find(entry => entry.insights)?.insights?.(directory, live) ?? {}
}
