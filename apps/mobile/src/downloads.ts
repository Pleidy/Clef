import type { PhoneFrame } from '@clef/contracts'

type Chunk = Extract<PhoneFrame, { type: 'phone.chunk' }>
type Request = Extract<PhoneFrame, { type: 'phone.download' }>
const block = 48 * 1024

// Bound both the number of requests and the out-of-order data held in memory.
export class Downloads {
  private active = new Map<string, (frame?: Chunk) => void>()
  cancel() {
    for (const receive of this.active.values()) receive()
  }
  receive(frame: Chunk) { this.active.get(frame.id)?.(frame) }
  read(subscriptionId: string, id: string, size: number, position: number,
    send: (request: Request) => boolean, consume: (data: string, length: number) => void, signal?:AbortSignal) {
    return new Promise<void>((resolve, reject) => {
      if (this.active.has(id) || position < 0 || position >= size) return reject(Error('附件请求无效'))
      const pending = new Map<number, Chunk>()
      let next = position
      let timer: ReturnType<typeof setTimeout>
      const cancel=()=>finish(false)
      const finish = (ok: boolean) => {
        signal?.removeEventListener('abort',cancel)
        clearTimeout(timer)
        this.active.delete(id)
        if (ok) resolve()
        else reject(Error('附件传输中断'))
      }
      const fill = () => {
        clearTimeout(timer)
        timer = setTimeout(() => finish(false), 20000)
        while (next < size && next < position + 3 * block) {
          const offset = next
          next += block
          if (!send({ type: 'phone.download', id, subscriptionId, offset })) return finish(false)
        }
      }
      this.active.set(id, frame => {
        if (!frame || frame.subscriptionId !== subscriptionId || frame.failed) return finish(false)
        if (frame.offset < position || frame.offset >= next || (frame.offset - position) % block) return
        pending.set(frame.offset, frame)
        if (!pending.has(position)) return
        try {
          while (pending.has(position)) {
            const part = pending.get(position)!
            pending.delete(position)
            const length = Math.min(block, size - position)
            if (part.done !== (position + length === size)) return finish(false)
            consume(part.data, length)
            position += length
          }
          if (position === size) finish(true)
          else fill()
        } catch { finish(false) }
      })
      if(signal?.aborted)return cancel()
      signal?.addEventListener('abort',cancel)
      try { fill() } catch { finish(false) }
    })
  }
}
