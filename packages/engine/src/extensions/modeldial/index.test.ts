import { mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { insights } from './index.ts'

it('hides cached scores from phones when the extension is disabled',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(),'insights-'))
  const board={published:1,entries:[{model:'example',effort:'high',score:90}]}
  writeFileSync(join(dir.path,'modeldial.json'),JSON.stringify({version:1,data:{enabled:true,board}}))
  for(const modeldial of [true,false]){
    writeFileSync(join(dir.path,'extensions.json'),JSON.stringify({version:1,enabled:{modeldial}}))
    expect(await insights(dir.path,()=>true)).toEqual(modeldial?{board}:{})
  }
})
