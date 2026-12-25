import { mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { versions, type Json } from '@clef/wire'
import { expect, it } from 'vitest'
import { managementPeer } from './management.ts'
import { preferences } from './preferences.ts'

it('persists desktop list changes without a phone service', async () => {
  using dir=mkdtempDisposableSync(join(tmpdir(),'list-'))
  const sent:Json[]=[]
  const handle=managementPeer(preferences({},dir.path),{
    send(value){sent.push(value)}, closed:Promise.withResolvers<void>().promise, close(){},
  },async()=>{})
  await handle({type:'hello',client:'desktop',versions})
  const patch={order:['b','a'],folders:{team:{name:'Team',pinned:true}}}
  await handle({type:'phone.manage',action:{kind:'preferences',seed:false,patch}})
  expect(sent).toEqual([{type:'phone.preferences',value:patch}])
  expect(preferences({},dir.path).read()).toEqual(patch)
})
