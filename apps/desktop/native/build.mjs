import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

if(process.platform==='darwin'){
  const headers=[process.env.NODE_INCLUDE_DIR,resolve(dirname(process.execPath),'../include/node'),
    '/opt/homebrew/include/node','/usr/local/include/node'].find(p=>p&&existsSync(join(p,'node_api.h')))
  if(!headers)throw Error('Set NODE_INCLUDE_DIR to the directory containing node_api.h')
  mkdirSync('out/native',{recursive:true})
  execFileSync('xcrun',['clang','-O2','-fobjc-arc','-bundle','-undefined','dynamic_lookup','-framework','AppKit',
    '-I'+headers,'native/tray.m','-o','out/native/metrics.node'],{stdio:'inherit'})
}
