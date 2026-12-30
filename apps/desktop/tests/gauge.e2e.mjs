// Run with Node. Only the gauge entry points and isolated test windows are loaded.
import { execFileSync } from 'node:child_process'
import { mkdtempDisposableSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'vite'

using dir=mkdtempDisposableSync(join(tmpdir(),'clef-gauge-'))
for (const [input,format,entryFileNames] of [
  ['tests/gauge-window.mjs','es','main/test.mjs'],['src/extensions/usage/gauge-preload.ts','cjs','preload/gauge.cjs']
]) {
  await build({configFile:false,ssr:{noExternal:true,external:['electron']},build:{
    ssr:true,target:'node24',outDir:dir.path,emptyOutDir:false,
    rolldownOptions:{input,external:['electron'],output:{format,entryFileNames}}
  }})
}
await build({configFile:false,root:'src/renderer',base:'./',build:{outDir:join(dir.path,'renderer'),
  rolldownOptions:{input:resolve('src/renderer/gauge.html')}}})
execFileSync(createRequire(import.meta.url)('electron'),[join(dir.path,'main/test.mjs')],{
  cwd:dir.path,stdio:'inherit',env:{HOME:dir.path,TMPDIR:dir.path,CLEF_DATA_DIR:dir.path,PATH:process.env.PATH,CLEF_TEST_SHOTS:process.env.CLEF_TEST_SHOTS}
})
