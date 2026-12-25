import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { MainExtension, Context } from '../../main/extensions'
import { manifest } from './manifest'

export default {
  manifest, engine:true, initial:()=>true,
  async start(context:Context) {
    const { startPhone }=await import('./runtime')
    return startPhone(context)
  },
  count(directory){
    try{return JSON.parse(readFileSync(join(directory,'phones.json'),'utf8')).devices.filter((d:{status:string})=>d.status==='active').length}
    catch{return 0}
  },
  accounts:(_directory,service)=>service==='relay'?['deployment']:[],
} satisfies MainExtension
