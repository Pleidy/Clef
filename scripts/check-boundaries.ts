import { globSync, readFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { dirname, join } from 'node:path'
import ts from 'typescript'
import rules from './process-boundaries.json' with { type: 'json' }

function allowed(specifier: string, file: string, root: string, allow: string[]) {
  if (specifier.startsWith('.')) {
    const target = join(dirname(file), specifier)
    return target === root || target.startsWith(root + '/') || allow.includes(target)
  }
  if (isBuiltin(specifier)) {
    if (allow.includes('node:*')) return true
    specifier = 'node:' + specifier.replace(/^node:/, '')
  }
  return allow.some(name => specifier === name || specifier.startsWith(name + '/'))
}

export function boundaryViolations(cwd: string) {
  const errors: string[] = []
  for (const [role, { roots, allow }] of Object.entries(rules)) {
    for (const root of roots) {
      const files = globSync(root + '/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}', {
        cwd,
        exclude: ['**/*.test.*', '**/*.spec.*', '**/__tests__/**'],
      })
      for (const file of files) {
        const source = readFileSync(join(cwd, file), 'utf8')
        const { importedFiles } = ts.preProcessFile(source, true, true)
        for (const { fileName, pos } of importedFiles) {
          if (!allowed(fileName, file, root, allow)) {
            const line = source.slice(0, pos).split('\n').length
            errors.push(`${file}:${line}  ${role} 禁止导入 ${fileName}`)
          }
        }
      }
    }
  }
  for (const root of ['apps/desktop/src','packages/engine/src']) {
    const registries = root.startsWith('apps') ? ['main.ts','renderer.ts'] : ['index.ts']
    const owner = (path:string) => path.match(/(?:^|\/)extensions\/([^/]+)\//)?.[1]
    for (const file of globSync(root+'/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}', {cwd,exclude:['**/*.test.*','**/*.spec.*']})) {
      if (registries.some(name=>file===root+'/extensions/'+name)) continue
      const source=readFileSync(join(cwd,file),'utf8')
      for (const {fileName,pos} of ts.preProcessFile(source,true,true).importedFiles) {
        const target=owner(fileName.startsWith('.') ? join(dirname(file),fileName) : fileName)
        const helper=/^(?:@clef|packages)\/remote-(?:host|bridge)(?:\/|$)/.test(fileName.startsWith('.')?join(dirname(file),fileName):fileName)
        if (helper&&owner(file)!=='remote'||target && target!==owner(file)) {
          errors.push(`${file}:${source.slice(0,pos).split('\n').length}  禁止直接导入扩展 ${fileName}`)
        }
      }
    }
  }
  return errors
}

if (import.meta.main) {
  const errors = boundaryViolations(process.cwd())
  if (errors.length) throw new Error(errors.join('\n'))
  console.log('进程边界检查通过')
}
