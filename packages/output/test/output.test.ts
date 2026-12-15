import { appendFile, mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { OutputStore, type OutputEvent, type OutputPage } from '../src/index.js'

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'com.clef.output-'))
  onTestFinished(() => rm(dir, { recursive: true }))
  return { dir, store: new OutputStore(dir, 7) }
}

const bytes = (page: OutputPage) => Buffer.from(page.data, 'base64')

it('pushes before storage completes and reports byte gaps on replay across ring wraps', async () => {
  const { store } = await fixture()
  await store.open('one')
  const events: OutputEvent[] = []
  const unsubscribe = store.subscribe('one', 0, event => events.push(event))
  const first = store.append('one', Buffer.from('一二'))
  const second = store.append('one', Buffer.from('三四'))
  expect(events.map(e => e.offset)).toEqual([0, 6])
  unsubscribe()
  await Promise.all([first, second])
  const replay: OutputEvent[] = []
  store.subscribe('one', 3, event => replay.push(event))
  expect(replay[0]).toEqual({ type: 'gap', commandId: 'one', offset: 3, droppedBytes: 2 })
  expect(replay[1]).toMatchObject({ type: 'data', offset: 5, nextOffset: 12 })
  expect(Buffer.concat([bytes(await store.read('one', 3, 2)), bytes(replay[1] as OutputPage)]))
    .toEqual(Buffer.from('二三四'))
  await store.append('one', Buffer.from('0123456789'))
  expect(events).toHaveLength(2)
  const tail: OutputEvent[] = []
  store.subscribe('one', 16, event => tail.push(event))
  expect(bytes(tail[0] as OutputPage).toString()).toBe('456789')
  await store.close('one')
})

it('persists compressed blocks and pages by command and raw offset after reopening', async () => {
  const { store, dir } = await fixture()
  const id = 'cmd/一'
  await store.open(id)
  await store.open('other')
  const log = Buffer.concat([Buffer.alloc(65534, 65), Buffer.from('跨块'), Buffer.from([0, 255])])
  const writing = store.append(id, log)
  await store.append('other', Buffer.from('second'))
  expect(bytes(await store.read('other', 0, 10)).toString()).toBe('second')
  await writing
  await store.close(id)
  await store.close('other')
  for (const name of await readdir(dir)) expect((await stat(join(dir, name))).size).toBeLessThan(1024)
  const reopened = new OutputStore(dir, 7)
  expect(await reopened.open(id)).toBe(log.length)
  await reopened.append(id, Buffer.from('end'))
  const page = await reopened.read(id, 65535, 6)
  expect(bytes(page)).toEqual(log.subarray(65535, 65541))
  const last = await reopened.read(id, page.nextOffset, 99)
  expect(bytes(last)).toEqual(Buffer.from([255, 101, 110, 100]))
  expect(bytes(await reopened.read(id, last.nextOffset, 10))).toHaveLength(0)
  await reopened.close(id)
})

it('streams archived lines across compressed blocks and split UTF-8 without loading the whole file', async () => {
  const { store } = await fixture()
  await store.open('lines')
  const line = 'a'.repeat(65535) + '中'
  try {
    await store.append('lines', Buffer.from(line + '\nlast'))
    const lines: string[] = []
    for await (const value of store.lines('lines')) lines.push(value)
    expect(lines).toEqual([line, 'last'])
  } finally { await store.close('lines') }
})

it('removes an incomplete final block before appending after recovery', async () => {
  const { store, dir } = await fixture()
  await store.open('turn')
  await store.append('turn', Buffer.from('first'))
  await store.close('turn')
  await appendFile(join(dir, (await readdir(dir))[0]!), Buffer.from([0, 0, 0, 8, 0, 0, 0, 25, 31]))
  expect(await store.open('turn')).toBe(5)
  await store.append('turn', Buffer.from('second'))
  await store.close('turn')
  expect(await store.open('turn')).toBe(11)
  expect(bytes(await store.read('turn', 0, 11)).toString()).toBe('firstsecond')
  await store.close('turn')
})
