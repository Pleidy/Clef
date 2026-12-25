import type { MainExtension } from '../../main/extensions'
import { manifest } from './manifest'

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export default {
  manifest, initial:()=>true,
  accounts(directory,service) {
    const state=JSON.parse(readFileSync(join(directory,'phones.json'),'utf8'))
    return service==='relay' ? [state.host,'deployment'] : state.devices.map((d:{deviceId:string})=>state.host+'/'+d.deviceId)
  },
} satisfies MainExtension
