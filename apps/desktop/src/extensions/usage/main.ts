import type { Context } from '../../main/extensions'

export { manifest } from './manifest'
export type * from './usage-source'
export type { SourceId } from './metric-sources'
export { sourceIds } from './metric-sources'
export { windowSpeed } from './metric-speed'
export { LocalIndex } from './metrics-index'

export const initial=()=>true
export async function start(context:Context) {
  const { startUsage }=await import('./runtime')
  return startUsage(context)
}
