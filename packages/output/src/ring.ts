export class ByteRing {
  private readonly bytes: Buffer
  private size = 0
  end: number

  constructor(capacity: number, end: number) {
    this.bytes = Buffer.alloc(capacity)
    this.end = end
  }

  get start() {
    return this.end - this.size
  }

  append(bytes: Buffer) {
    const capacity = this.bytes.length
    this.end += bytes.length
    this.size = Math.min(capacity, this.size + bytes.length)
    const tail = bytes.subarray(-capacity)
    const at = (this.end - tail.length) % capacity
    const first = tail.copy(this.bytes, at)
    tail.copy(this.bytes, 0, first)
  }

  read(offset: number) {
    const at = offset % this.bytes.length
    const result = Buffer.allocUnsafe(this.end - offset)
    const first = this.bytes.copy(result, 0, at)
    this.bytes.copy(result, first)
    return result
  }
}
