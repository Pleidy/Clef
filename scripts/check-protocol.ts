import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'

const source = 'packages/contracts/src'
const versionFile = source + '/version.ts'

function protocolVersion(text: string) {
  const file = ts.createSourceFile(versionFile, text, ts.ScriptTarget.Latest)
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue
    if (!statement.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue
    for (const declaration of statement.declarationList.declarations) {
      if (declaration.name.getText(file) !== 'PROTOCOL_VERSION') continue
      let value = declaration.initializer
      if (value && ts.isAsExpression(value)) value = value.expression
      if (value && ts.isNumericLiteral(value) && Number.isInteger(Number(value.text))) {
        return Number(value.text)
      }
    }
  }
  throw new Error(`${versionFile} 需要导出整数 PROTOCOL_VERSION`)
}

export function checkProtocol(cwd: string, base: string) {
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  const changed = git('diff', '--no-renames', '--name-only', base, '--', source)
  if (!changed) return
  if (!changed.split('\n').includes(versionFile)) {
    throw new Error(`contracts 源码有变更，请在 ${versionFile} 提升 PROTOCOL_VERSION`)
  }
  const before = git('ls-tree', '--name-only', base, '--', versionFile)
    ? protocolVersion(git('show', `${base}:${versionFile}`))
    : 0
  const after = protocolVersion(readFileSync(join(cwd, versionFile), 'utf8'))
  if (after <= before) throw new Error(`PROTOCOL_VERSION 必须高于 ${before}，当前为 ${after}`)
}

if (import.meta.main) {
  checkProtocol(process.cwd(), process.argv[2] ?? 'HEAD')
  console.log('协议版本棘轮检查通过')
}
