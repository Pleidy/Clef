import { FrameReader, MAX_BYTES } from '@clef/wire/frames'

export { encodeFrame } from '@clef/wire/frames'

export function decodeFrames<T>(receive: (value: T) => void) {
  const reader = new FrameReader()
  reader.limit = MAX_BYTES
  return (chunk: Buffer) => {
    for (const message of reader.read(chunk)) receive(message as T)
  }
}
