import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { LOCAL_MIN_VERSION } from '../packages/contracts/src/version.ts'
import { localFields } from '../packages/engine/src/local-replies.ts'
import { directory, filename, localFile, serializeLocal, serializeSchemas } from '../packages/contracts/test/snapshot.ts'

export type Schema = {
  properties?: Record<string, Schema>
  required?: string[]
  items?: Schema
  oneOf?: Schema[]
  anyOf?: Schema[]
  const?: string
  [key: string]: unknown
}
type Snapshot = { version: number, schemas: Record<string, Schema> }

const tag = (s: Schema) => s.properties?.kind?.const ?? s.properties?.status?.const

function breaking(before: Schema, after: Schema, path: string): string | undefined {
  for (const name of after.required ?? []) {
    if (!before.required?.includes(name)) return path + '.' + name + ' 新增必填'
  }
  for (const [name, field] of Object.entries(before.properties ?? {})) {
    const next = after.properties?.[name]
    if (!next) return path + '.' + name + ' 删除或改名'
    const change = breaking(field, next, path + '.' + name)
    if (change) return change
  }
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (key === 'properties' || key === 'required' || isDeepStrictEqual(before[key], after[key])) continue
    if (key === 'items' && before.items && after.items) {
      const change = breaking(before.items, after.items, path + '[]')
      if (change) return change
    } else if ((key === 'oneOf' || key === 'anyOf') && before[key] && after[key]) {
      for (const [i, variant] of before[key].entries()) {
        const name = tag(variant)
        const next = name ? after[key].find(v => tag(v) === name) : after[key][i]
        const branch = path + '[' + (name ?? i) + ']'
        if (!next) return branch + ' 删除或改名'
        const change = breaking(variant, next, branch)
        if (change) return change
      }
    } else return path + '.' + key + ' 类型或约束变化'
  }
}

// v31 clients reject unknown fields, even when the sender marks them optional.
export function checkStrictReplies(next: Snapshot) {
  if (LOCAL_MIN_VERSION >= 32) return
  const strict = JSON.parse(readFileSync(new URL('v31.json', directory), 'utf8')).schemas
  function visit(old: Schema, current: Schema, message: string, path: string) {
    for (const [key, field] of Object.entries(current.properties ?? {})) {
      const name = path + key
      const previous = old.properties?.[key]
      if (previous) visit(previous, field, message, name + '.')
      else if (!current.required?.includes(key) &&
        !localFields.some(rule => rule.message === message && rule.field === name && rule.since === 32)) {
        throw Error(`${message}.${name} 是 v31 未知的可选字段，请在 packages/engine/src/local-replies.ts 的 localFields 添加 { message: '${message}', field: '${name}', since: 32 }`)
      }
    }
    if (old.items && current.items) visit(old.items, current.items, message, path)
    const variants = old.oneOf ?? old.anyOf ?? []
    for (const [i, branch] of (current.oneOf ?? current.anyOf ?? []).entries()) {
      const previous = tag(branch) ? variants.find(v => tag(v) === tag(branch)) : variants[i]
      if (previous) visit(previous, branch, message, path)
    }
  }
  for (const [name, schema] of Object.entries(next.schemas)) {
    if (['Hello', 'AgentQuery', 'Command', 'ReceiptLookup', 'ItemRequest'].includes(name) || !strict[name]) continue
    const before = JSON.parse(JSON.stringify(strict[name], (_, value) => {
      while (value?.$ref) value = value.$ref.startsWith('__shared#/$defs/')
        ? strict.__shared.$defs[value.$ref.split('/').at(-1)] : strict[value.$ref]
      return value
    }))
    visit(before, schema, schema.properties?.type?.const ?? name, '')
  }
}

export function checkVersions(wire: Snapshot, current: Snapshot, local: Snapshot, next: Snapshot) {
  checkStrictReplies(next)
  const errors = []
  if (current.version <= wire.version && !isDeepStrictEqual(wire.schemas, current.schemas))
    errors.push('手机或桌面消息定义变化，请提升 PROTOCOL_VERSION')
  if (next.version <= local.version) {
    const change = breaking({ properties: local.schemas }, { properties: next.schemas }, 'local')
    if (change) errors.push(change + '，请提升 LOCAL_VERSION')
  }
  if (errors.length) throw Error(errors.join('\n'))
}

if (import.meta.main) {
  const base = process.argv[2] ?? 'HEAD'
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  const dir = 'packages/contracts/test/snapshots/'
  const files = git('ls-tree', '--name-only', base, '--', dir).trim().split('\n')
  const last = files.filter(f => /\/v\d+\.json$/.test(f)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1)
  const wire = serializeSchemas()
  const local = serializeLocal()
  const baseline = dir + 'local.json'
  if (last) checkVersions(JSON.parse(git('show', base + ':' + last)), JSON.parse(wire),
    JSON.parse(files.includes(baseline) ? git('show', base + ':' + baseline) : readFileSync(localFile, 'utf8')), JSON.parse(local))
  if (wire !== readFileSync(filename, 'utf8') || local !== readFileSync(localFile, 'utf8'))
    throw Error('消息快照未同步，请在 packages/contracts 执行 pnpm snapshot')
  console.log('协议版本棘轮检查通过')
}
