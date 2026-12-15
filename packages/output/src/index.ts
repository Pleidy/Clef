import { createHash } from 'node:crypto'
import { mkdir, open, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gzip, gunzip } from 'node:zlib'
import type { OutputPage, Subscriber } from './ports.ts'
import { ByteRing } from './ring.ts'

export type * from './ports.ts'

const compress = promisify(gzip)
const decompress = promisify(gunzip)
const blockBytes = 64 * 1024
// Each gzip member is prefixed by two uint32be lengths (raw, compressed).
const headerBytes = 8

interface Block {
  offset: number
  position: number
  length: number
}

interface Command {
  file: FileHandle
  blocks: Block[]
  ring: ByteRing
  subscribers: Set<Subscriber>
  pending: Promise<void>
}

function page(commandId: string, offset: number, bytes: Buffer): OutputPage {
  return { commandId, offset, nextOffset: offset + bytes.length, data: bytes.toString('base64') }
}

export class OutputStore {
  private readonly commands = new Map<string, Command>()
  private readonly directory: string
  private readonly ringBytes: number

  constructor(directory: string, ringBytes: number) {
    this.directory = directory
    this.ringBytes = ringBytes
  }

  // One writer per command. Rebuild the index without decompressing history.
  async open(commandId: string, readOnly = false) {
    await mkdir(this.directory, { recursive: true })
    const name = createHash('sha256').update(commandId).digest('hex')
    const file = await open(join(this.directory, name + '.blocks'), 'a+', 0o600)
    const blocks: Block[] = []
    let offset = 0
    const header = Buffer.alloc(headerBytes)
    try {
      const { size } = await file.stat()
      for (let position = 0; position < size;) {
        const { bytesRead } = await file.read(header, 0, headerBytes, position)
        const length = header.readUInt32BE(4)
        position += headerBytes
        if (bytesRead !== headerBytes || position + length > size) {
          if (!readOnly) await file.truncate(position - headerBytes)
          break
        }
        blocks.push({ offset, position, length })
        offset += header.readUInt32BE(0)
        position += length
      }
    } catch (error) {
      await file.close()
      throw error
    }
    this.commands.set(commandId, {
      file, blocks, ring: new ByteRing(this.ringBytes, offset),
      subscribers: new Set(), pending: Promise.resolve(),
    })
    return offset
  }

  subscribe(commandId: string, offset: number, receive: Subscriber) {
    const { ring, subscribers } = this.commands.get(commandId)!
    const start = Math.max(offset, ring.start)
    if (start > offset) receive({ type: 'gap', commandId, offset, droppedBytes: start - offset })
    if (start < ring.end) receive({ type: 'data', ...page(commandId, start, ring.read(start)) })
    subscribers.add(receive)
    return () => subscribers.delete(receive)
  }

  append(commandId: string, data: Uint8Array): Promise<void> {
    const command = this.commands.get(commandId)!
    const { file, blocks, ring, subscribers } = command
    const bytes = Buffer.from(data)
    const offset = ring.end
    ring.append(bytes)
    // Serialize disk appends independently of the synchronous live path.
    command.pending = command.pending.then(async () => {
      for (let i = 0; i < bytes.length; i += blockBytes) {
        const raw = bytes.subarray(i, i + blockBytes)
        const compressed = await compress(raw)
        const header = Buffer.alloc(headerBytes)
        header.writeUInt32BE(raw.length)
        header.writeUInt32BE(compressed.length, 4)
        const last = blocks.at(-1)
        const position = (last ? last.position + last.length : 0) + headerBytes
        await file.appendFile(Buffer.concat([header, compressed]))
        blocks.push({ offset: offset + i, position, length: compressed.length })
      }
    })
    if (subscribers.size) {
      const event = { type: 'data', ...page(commandId, offset, bytes) } as const
      for (const receive of subscribers) receive(event)
    }
    return command.pending
  }

  async *lines(commandId: string) {
    const { file, blocks, pending } = this.commands.get(commandId)!
    await pending
    const decoder = new TextDecoder()
    let rest = ''
    for (const { position, length } of blocks) {
      const compressed = Buffer.allocUnsafe(length)
      await file.read(compressed, 0, length, position)
      const lines = (rest + decoder.decode(await decompress(compressed), { stream: true })).split('\n')
      rest = lines.pop()!
      yield* lines
    }
    rest += decoder.decode()
    if (rest) yield rest
  }

  async read(commandId: string, offset: number, maxBytes: number): Promise<OutputPage> {
    const { file, blocks, pending, ring } = this.commands.get(commandId)!
    const end = Math.min(offset + maxBytes, ring.end)
    await pending
    let low = 0
    let high = blocks.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (blocks[mid]!.offset <= offset) low = mid + 1
      else high = mid
    }
    const parts: Buffer[] = []
    for (let i = low - 1; i >= 0 && i < blocks.length; i++) {
      const block = blocks[i]!
      if (block.offset >= end) break
      const compressed = Buffer.allocUnsafe(block.length)
      await file.read(compressed, 0, block.length, block.position)
      const raw = await decompress(compressed)
      parts.push(raw.subarray(Math.max(0, offset - block.offset), end - block.offset))
    }
    return page(commandId, offset, Buffer.concat(parts))
  }

  async close(commandId: string) {
    const { file, pending } = this.commands.get(commandId)!
    this.commands.delete(commandId)
    try {
      await pending
    } finally {
      await file.close()
    }
  }
}
