import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, globSync, mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const desktop='apps/desktop/src/extensions'
const engine='packages/engine/src/extensions'
const manifests=new Map<string,string[]>()
for(const file of globSync(desktop+'/*/manifest.ts')) {
  const {manifest}=await import(pathToFileURL(file).href)
  manifests.set(manifest.id,manifest.requires)
}
const remove=new Set<string>()
function include(id:string) {
  if(!manifests.has(id))throw Error('未知扩展 '+id)
  if(remove.has(id))return
  remove.add(id)
  for(const [key,requires] of manifests)if(requires.includes(id))include(key)
}
const args=process.argv.slice(2)
const windows=args.indexOf('--window')
for(const id of windows<0?args:args.slice(0,windows))include(id)
if(!remove.size)throw Error('请指定要拿掉的扩展 id')

using temp=mkdtempDisposableSync(join(tmpdir(),'clef-extensions-'))
const cwd=temp.path
const files=execFileSync('git',['ls-files','-co','--exclude-standard','-z'],{encoding:'utf8'})
for(const file of files.split('\0')) {
  if(!file||!existsSync(file))continue
  cpSync(file,join(cwd,file))
}
// Resolve workspace packages inside the temporary tree, sharing only installed dependencies.
for(const dir of ['.',...globSync('{apps,packages}/*/package.json').map(file=>dirname(file))]) {
  const modules=join(dir,'node_modules')
  if(!existsSync(modules))continue
  mkdirSync(join(cwd,modules),{recursive:true})
  for(const name of readdirSync(modules)) {
    const path=join(modules,name)
    if(name!=='@clef') {
      symlinkSync(join(process.cwd(),path),join(cwd,path))
      continue
    }
    mkdirSync(join(cwd,path))
    for(const pkg of readdirSync(path)) {
      const src=relative(process.cwd(),realpathSync(join(path,pkg)))
      symlinkSync(join(cwd,src),join(cwd,path,pkg))
    }
  }
}
for(const id of remove) {
  for(const root of [desktop,engine])rmSync(join(cwd,root,id),{recursive:true,force:true})
}
for(const registry of [desktop+'/main.ts',desktop+'/renderer.ts',engine+'/index.ts']) {
  const file=join(cwd,registry)
  const lines=readFileSync(file,'utf8').split('\n')
  writeFileSync(file,lines.filter(line=>![...remove].some(id=>line.includes("from './"+id+"/"))).join('\n'))
}
console.log('已拿掉',...remove)
for(const args of [['typecheck'],['--filter','@clef/engine','build'],['--filter','@clef/desktop','build']]) {
  execFileSync('pnpm',args,{cwd,stdio:'inherit'})
}
if(windows>=0)for(const spec of args.slice(windows+1)){
  const [file,...cases]=spec.split(' ')
  console.log('窗口测试',spec)
  const desktopDir=join(cwd,'apps/desktop')
  const result=spawnSync(process.execPath,[resolve(desktopDir,'tests',file),...cases],{cwd:desktopDir,stdio:'inherit'})
  if(result.status!==0)process.exitCode=1
}
