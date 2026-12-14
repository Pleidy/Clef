import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import pin from '../node-runtime-pin.json' with { type: 'json' }
import { archiveName, verify } from './verify.ts'

const [directory, target = `${process.platform}-${process.arch}`] = process.argv.slice(2)
const name = archiveName(target)
const file = join(directory, name)
const response = await fetch(`https://nodejs.org/dist/v${pin.version}/${name}`)
if (!response.ok) throw new Error(`下载 Node 失败 HTTP ${response.status}`)

const bytes = new Uint8Array(await response.arrayBuffer())
verify(name, bytes)
await mkdir(directory, { recursive: true })
await writeFile(file, bytes)
console.log(file)
