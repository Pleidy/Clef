import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { PhoneInsights } from '@clef/contracts'

export async function insights(directory:string, live:()=>boolean) {
  try {
    const file = join(directory,'modeldial.json')
    if ((await stat(file)).size > 1024*1024) return {}
    const cache = JSON.parse(await readFile(file,'utf8'))
    const state = JSON.parse(await readFile(join(directory,'extensions.json'),'utf8'))
    if (cache.version !== 1 || !state.enabled.modeldial || !live()) return {}
    const {status,board,failed} = cache.data
    return PhoneInsights.parse({status:failed?.status ? undefined : status, board:failed?.board ? undefined : board})
  } catch { return {} }
}
