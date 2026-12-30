import { mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { TerminalEvent } from '@clef/contracts'
import { terminalPool } from './pool.ts'

it('replays only the retained byte range and waits for the host exit before removing a tab', async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), 'sh-tail-'))
  const events: TerminalEvent[] = []
  const requests: unknown[] = []
  const push = (event: TerminalEvent) => events.push(event)
  const pool = terminalPool(temp.path, 'host', request => requests.push(request), () => 2)
  const terminal = { cwd: temp.path, shell: '/bin/sh', cols: 80, rows: 24 }
  const id = 'pty'
  pool.restore({ id, inputSeq: 4, sent: 2, acknowledged: 0, pid: 34, terminal })
  const bytes = Buffer.alloc(4 * 1024 * 1024 + 23, 65)
  pool.receive({ type: 'data', generation: 2, id, offset: 0, seq: 1, channel: 'pty', data: bytes.toString('base64') })
  await pool.execute({ kind: 'watch', id, offset: 0 }, push)
  expect(events[0].offset).toBe(23)
  await pool.execute({ kind: 'watch', id, offset: bytes.length - 3 }, push)
  expect(events[1]).toMatchObject({ data: 'QUFB', offset: bytes.length - 3 })
  const close = pool.execute({ kind: 'close', id }, push)
  expect(requests).toEqual([{ type: 'stop', generation: 2, id }])
  expect(pool.live()).toHaveLength(1)
  pool.receive({ type: 'exit', generation: 2, id, offset: bytes.length, seq: 2, code: 0, signal: null })
  expect(await close).toEqual([])
  expect(requests[1]).toMatchObject({ type: 'ack', id, seq: 2, offset: bytes.length })
  expect(events.at(-1)).toMatchObject({ kind: 'exit', id, code: 0 })
})
