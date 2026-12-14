import { expect, it } from 'vitest'
import { CommandOutput } from '../src/render.ts'

it('repairs a byte gap once when a live tail and UTF-8 pages overlap', () => {
  const output = new CommandOutput()
  const bytes = Buffer.from('执行日志\n')
  function append(offset: number, end: number) {
    output.append({ commandId: 'c', offset, data: bytes.subarray(offset, end).toString('base64') })
  }
  append(7, bytes.length)
  expect(output.missing).toBe(true)
  append(0, 5)
  append(3, 10)
  append(7, bytes.length)
  expect(output.missing).toBe(false)
  expect(Buffer.concat(output.chunks)).toEqual(bytes)
  expect(output.offset).toBe(bytes.length)
})
