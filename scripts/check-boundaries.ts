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
  return errors
}

if (import.meta.main) {
  const errors = boundaryViolations(process.cwd())
  if (errors.length) throw new Error(errors.join('\n'))
  console.log('进程边界检查通过')
}
