import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {buildBinary,build} from 'plist'
import {expect,it} from 'vitest'
import {reportEnabled} from '../src/main/report'

it('decodes only the report flag in binary and XML preferences, including large data',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'report-preferences-'))
  const file=join(dir,'test.plist')
  try{
    for(const encode of [buildBinary,build]){
      for(const enabled of [true,false]){
        const report=Buffer.from(JSON.stringify({enabled,ignored:'x'.repeat(12000)}))
        writeFileSync(file,encode({report}))
        expect(await reportEnabled(file)).toBe(enabled)
      }
      writeFileSync(file,encode({}))
      expect(await reportEnabled(file)).toBe(false)
    }
  }finally{rmSync(dir,{recursive:true,force:true})}
})
it('unreadable, damaged, mistyped and undecodable preferences remain unknown',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'report-preferences-'))
  const file=join(dir,'test.plist')
  try{
    expect(await reportEnabled(file)).toBeUndefined()
    for(const bytes of ['malformed',buildBinary({report:'wrong type'}),buildBinary({report:Buffer.from('{')}),
      buildBinary({report:Buffer.from('{"enabled":1}')}),buildBinary({report:Buffer.from('{}')})]){
      writeFileSync(file,bytes)
      expect(await reportEnabled(file)).toBeUndefined()
    }
  }finally{rmSync(dir,{recursive:true,force:true})}
})
