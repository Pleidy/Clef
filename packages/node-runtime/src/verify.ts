import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import pin from '../node-runtime-pin.json' with { type: 'json' }

export function archiveName(target: string) {
  const platform = target.replace(/^win32-/, 'win-')
  const extension = platform.startsWith('win-') ? 'zip' : 'tar.gz'
  const name = `node-v${pin.version}-${platform}.${extension}`
  if (!Object.hasOwn(pin.sha256, name)) throw new Error(`未固定该平台的 Node 归档 ${target}`)
  return name
}

export function verify(name: string, bytes: Uint8Array) {
  const hashes: Record<string, string> = pin.sha256
  if (createHash('sha256').update(bytes).digest('hex') !== hashes[name]) {
    throw new Error(`Node 归档与固定的 SHA-256 不匹配 ${name}`)
  }
}

if (import.meta.main) {
  const file = process.argv[2]
  verify(basename(file), await readFile(file))
  console.log(`SHA-256 OK  ${basename(file)}`)
}
