import { chmodSync, linkSync, mkdirSync, mkdtempDisposableSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { expect, it, vi } from 'vitest'
import type { AdminResult, NativeHistorySession } from '@clef/contracts'
import type { SessionRow } from '../src/ports'
import { localFiles, previewResponse, registerDeliveries, unauthorized } from '../src/main/local-file'
import { management } from '../src/main/management'
import { desktopHandler } from '../src/main/ipc'
import { imageHref, viewKind } from '../src/renderer/file-viewer'

function fixture(drivers: NativeHistorySession['driver'][] = []) {
  const tmp = mkdtempDisposableSync(join(tmpdir(), 'clef-files-'))
  const root = realpathSync(tmp.path)
  const project = join(root, 'project')
  const reveal = vi.fn()
  const summaries = new Map([['s', { projectId: project } as SessionRow]])
  const query = vi.fn<Parameters<typeof localFiles>[3]>(async command => {
    if (command.kind !== 'detail' || !drivers.includes(command.driver)) return { kind: 'error', code: 'unknown-native-session' }
    const session: NativeHistorySession = { driver: command.driver, nativeId: command.nativeId, title: '', cwd: join(root, 'external'),
      origin: 'unknown', writer: null, updatedAt: 0 }
    return { kind: 'detail', session, messages: [], next: null }
  })
  const files = localFiles(join(root, 'data'), join(root, 'brain'), summaries, query, reveal)
  function write(path: string, value: string | Buffer = 'content') {
    const file = join(root, path)
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, value)
    return pathToFileURL(file).href
  }
  return { [Symbol.dispose]: () => tmp.remove(), files, project, root, write, reveal, query }
}

function delivery(nativeId: string, cwd: string, files: string[]): Extract<AdminResult, { kind: 'detail' }> {
  return { kind: 'detail', session: { driver: 'claude', nativeId, cwd, title: '', origin: 'desktop', writer: null, updatedAt: 1 },
    messages: [{ role: 'assistant', text: '', meta: { tools: [{ name: 'SendUserFile', status: 'done', summary: JSON.stringify(files) }] },
      deliveries: [{ slot: 0, files }] }], next: null }
}

it('indexes a group once from engine dialogue and retains earlier sends across updates and archived pages', async () => {
  using f = fixture(['claude'])
  const externalId = 'pictures'
  const png = Buffer.from('89504e470d0a1a0a', 'hex')
  const urls = ['a','b','c'].map(name => f.write('draft/' + name + '.png', png))
  chmodSync(fileURLToPath(urls[0]), 0o755)
  const page = delivery(externalId, f.project, ['../draft/a.png', ...urls.slice(1).map(url => fileURLToPath(url))])
  const link = { query: vi.fn().mockResolvedValue(page) }
  const api = management(null!, null!, link as unknown as Parameters<typeof management>[2], null!)
  const read = () => api.dispatch({ method: 'providerAdmin', command: { kind: 'detail', driver: 'claude', nativeId: externalId, dialogue: true } })
  await read()
  const image = (href: string) => expect(f.files.open({ href, externalId })).resolves.toMatchObject({ kind: 'image', src: 'data:image/png;base64,' + png.toString('base64') })
  await Promise.all(urls.map(image))
  await f.files.open({ href: urls[0], externalId }, true)
  expect(f.reveal).toHaveBeenCalledWith(fileURLToPath(urls[0]))
  expect(link.query).toHaveBeenCalledOnce()
  expect(f.query).not.toHaveBeenCalled()
  const next = f.write('draft/new.png', png)
  link.query.mockResolvedValueOnce({ ...delivery(externalId, f.project, [fileURLToPath(next)]), replaceFrom: 1 })
  await read()
  await image(next)
  await image(urls[0])
  delete page.messages[0].deliveries
  page.copyAt = 2
  await read()
  await image(urls[1])
  await expect(f.files.open({ href: next, externalId })).rejects.toThrow(unauthorized)
})

it('distinguishes removed deliveries from private paths and rejects forged, failed and cross-session grants', async () => {
  using f = fixture(['claude'])
  const externalId = 'attachments'
  const sent = f.write('draft/sent.txt')
  const neighbor = f.write('draft/neighbor.txt')
  const failed = f.write('draft/failed.txt')
  const page = delivery(externalId, f.project, [fileURLToPath(sent)])
  const [failure] = delivery(externalId, f.project, [fileURLToPath(failed)]).messages
  failure.meta!.tools![0].status = 'failed'
  page.messages.push(failure)
  registerDeliveries(page)
  const owner = { mainFrame: { url: 'file:///test/index.html' } }
  const handle = desktopHandler(owner, owner.mainFrame.url, { files: f.files, sessions: null!, engine: null!, store: null!, keychain: null!, subscribeCounts: vi.fn() })
  const read = async (href: string, extra = {}) => JSON.parse(await handle({ sender: owner, senderFrame: owner.mainFrame },
    JSON.stringify({ method: 'readLocalFile', href, externalId, ...extra })))
  expect(await read(neighbor, { deliveries: [{ files: [fileURLToPath(neighbor)] }] })).toHaveProperty('error')
  expect(await read(sent, { externalId: 'other' })).toEqual({ error: unauthorized })
  expect(await read(failed)).toEqual({ error: unauthorized })
  expect(await read(neighbor)).toEqual({ error: unauthorized })
  unlinkSync(fileURLToPath(neighbor))
  unlinkSync(fileURLToPath(sent))
  expect(await read(neighbor)).toEqual({ error: unauthorized })
  expect(await read(sent)).toEqual({ value: { kind: 'missing' } })
})

it('retains deliveries from both pages after scrolling up in a Claude transcript', async () => {
  using f = fixture(['claude'])
  const externalId = 'pages'
  const files = ['first', 'last'].map(name => f.write('draft/' + name + '.txt'))
  const page = (index: number) => delivery(externalId, f.project, [fileURLToPath(files[index])])
  registerDeliveries({ ...page(1), next: 1 }, 0, true)
  registerDeliveries({ ...page(0), next: null }, 1, true)
  for (const href of files) await expect(f.files.open({ href, externalId })).resolves.toMatchObject({ kind: 'text' })
})

it('allows an ignored delivery but rejects .git and symbolic links and confines HTML to the delivered file', async () => {
  using f = fixture()
  const externalId = 'report'
  f.write('project/.gitignore', '*.txt')
  const ignored = f.write('project/ignored.txt')
  const git = f.write('project/.git/config')
  const html = f.write('draft/page.html', '<p>Report</p>')
  f.write('draft/shared.css')
  const link = join(f.root, 'draft/link')
  symlinkSync(fileURLToPath(ignored), link)
  registerDeliveries(delivery(externalId, f.project, ['ignored.txt', '.git/config', fileURLToPath(html), link]))
  const open = (href: string) => f.files.open({ href, externalId })
  expect(await open(ignored)).toMatchObject({ kind: 'text' })
  await expect(open(git)).rejects.toThrow(unauthorized)
  await expect(open(pathToFileURL(link).href)).rejects.toThrow()
  const preview = await open(html)
  if (preview?.kind !== 'html') throw Error('missing preview')
  expect(await (await previewResponse(new Request(preview.previewUrl))).text()).toBe(preview.text)
  expect((await previewResponse(new Request(new URL('shared.css', preview.previewUrl)))).status).toBe(403)
  unlinkSync(fileURLToPath(ignored))
  expect(await open(ignored)).toEqual({ kind: 'missing' })
})

it('opens a delivery directly under the system /tmp link', async () => {
  using f = fixture()
  const path = join('/tmp', crypto.randomUUID() + '.txt')
  writeFileSync(path, 'example', { flag: 'wx' })
  try {
    registerDeliveries(delivery('temporary', f.project, [path]))
    expect(await f.files.open({ href: pathToFileURL(path).href, externalId: 'temporary' })).toMatchObject({ kind: 'text', text: 'example' })
  } finally { unlinkSync(path) }
})

it('keeps project preview resources for a sent HTML file even through a linked project root', async () => {
  using f = fixture()
  const externalId = 'site'
  f.write('checkout/site/index.html', '<link rel="stylesheet" href="style.css">')
  f.write('checkout/site/style.css', 'body {}')
  symlinkSync(join(f.root, 'checkout'), f.project)
  registerDeliveries(delivery(externalId, f.project, ['site/index.html']))
  const href = pathToFileURL(join(f.project, 'site/index.html')).href
  const preview = await f.files.open({ href, externalId })
  if (preview?.kind !== 'html') throw Error('missing preview')
  const resource = await previewResponse(new Request(new URL('style.css', preview.previewUrl)))
  expect(await resource.text()).toBe('body {}')
})

it('checks delivered HTML without reading its contents or displacing a preview token', async () => {
  using f = fixture()
  const externalId = 'check'
  const href = f.write('draft/report.html', '<p>Report</p>')
  registerDeliveries(delivery(externalId, f.project, [fileURLToPath(href)]))
  const preview = await f.files.open({ href, externalId })
  if (preview?.kind !== 'html') throw Error('missing preview')
  await using handle = await open(fileURLToPath(href))
  using read = vi.spyOn(Object.getPrototypeOf(handle), 'readFile')
  for (let i = 0; i < 32; i++) expect(await f.files.exists({ href, externalId })).toBe(true)
  expect(read).not.toHaveBeenCalled()
  expect((await previewResponse(new Request(preview.previewUrl))).status).toBe(200)
  unlinkSync(fileURLToPath(href))
  expect(await f.files.exists({ href, externalId })).toBe(false)
})

it('uses engine roots and applies project restrictions to reads and reveals', async () => {
  using f = fixture()
  const href = f.write('project/code.ts')
  expect(await f.files.open({ href: href + '#L12-L20' })).toMatchObject({ kind: 'text', line: 12, extension: 'ts' })
  const outside = f.write('other/result.txt')
  f.write('project/.gitignore', '.env\n')
  symlinkSync(join(f.root, 'other/result.txt'), join(f.project, 'link'))
  linkSync(join(f.root, 'other/result.txt'), join(f.project, 'hard'))
  for (const url of [outside, f.write('project/.git/config'), f.write('project/.env'), f.write('project/.clef/worktrees/w/a'),
    pathToFileURL(join(f.project, 'link')).href, pathToFileURL(join(f.project, 'hard')).href]) {
    await expect(f.files.open({ href: url })).rejects.toThrow()
    await expect(f.files.open({ href: url }, true)).rejects.toThrow()
  }
  expect(f.reveal).not.toHaveBeenCalled()
  f.files.confirm('s', join(f.root, 'repo/sub'), join(f.root, 'repo'))
  for (const path of ['repo/a', 'repo/sub/b', 'data/scratch/a', 'data/worktrees/b'])
    expect(await f.files.open({ href: f.write(path) })).toMatchObject({ kind: 'text' })
})

it.each(['claude', 'codex', 'gemini'] as const)('accepts a non-UUID %s session only inside its cwd', async driver => {
  using f = fixture([driver])
  const externalId = 'external'
  const href = f.write('external/readme.md')
  expect(await f.files.open({ href, externalId })).toMatchObject({ kind: 'markdown', dir: join(f.root, 'external') })
  f.write('external/.gitignore', '.env')
  for (const path of ['external/.env', 'external/.git/config', 'notification.txt'])
    await expect(f.files.open({ href: f.write(path), externalId })).rejects.toThrow()
})

it('rejects ambiguous native IDs', async () => {
  using f = fixture(['claude', 'codex'])
  await expect(f.files.open({ href: f.write('external/a'), externalId: 'external' })).rejects.toThrow()
})

it('limits Antigravity access to the matching UUID brain directory', async () => {
  using f = fixture(['agy'])
  const externalId = crypto.randomUUID()
  const dir = 'brain/' + externalId
  f.write(dir + '/.gitignore', '*.md')
  const href = f.write(dir + '/docs/review.md')
  expect(await f.files.open({ href, externalId })).toMatchObject({ kind: 'markdown' })
  await f.files.open({ href, externalId }, true)
  expect(f.reveal).toHaveBeenCalledWith(join(f.root, dir, 'docs/review.md'))
  await expect(f.files.open({ href, externalId: crypto.randomUUID() })).rejects.toThrow()
  await expect(f.files.open({ href: f.write('brain/external/a'), externalId: 'external' })).rejects.toThrow()
  await expect(f.files.open({ href: f.write('external/a'), externalId })).rejects.toThrow()
})

it('scopes sandbox resources to the HTML directory and enforces ignore rules and CSP', async () => {
  using f = fixture()
  const href = f.write('project/site/index.html', '<script src="app.js"></script>')
  f.write('project/site/app.js', 'run()')
  f.write('project/.gitignore', '*.secret')
  f.write('project/site/a.secret')
  f.write('project/outside')
  symlinkSync(join(f.project, 'outside'), join(f.project, 'site/link'))
  const file = await f.files.open({ href })
  if (file?.kind !== 'html') throw Error('missing preview')
  const url = file.previewUrl
  expect(url).toMatch(/^clef-preview:\/\/[^/]+\/index.html$/)
  const get = (path: string) => previewResponse(new Request(new URL(path, url)))
  const response = await get(url)
  expect(response.headers.get('Content-Security-Policy')).toContain("connect-src 'none'")
  expect(await response.text()).toBe(file.text)
  expect(await (await get('app.js')).text()).toBe('run()')
  for (const path of ['clef-preview://unknown/index.html', '..%2Foutside', 'a.secret', 'link'])
    expect((await get(path)).status).toBe(403)
  expect(viewKind(file, false)).toBe('html')
  expect(viewKind(file, true)).toBe('text')
})

it('resolves local Markdown images and routes image, source and binary views', async () => {
  using f = fixture()
  expect(imageHref('/a b/docs', '../图.png')).toBe('file:///a%20b/%E5%9B%BE.png')
  expect(imageHref('/a', '/b/c.png')).toBe('file:///b/c.png')
  expect(imageHref('/a', 'https://example.com/image.png')).toBeUndefined()
  for (const [name, bytes, kind] of [
    ['chart.png', Buffer.from('89504e470d0a1a0a', 'hex'), 'image'], ['icon.svg', '<svg/>', 'image'],
    ['fake.jpg', 'abc', 'binary'], ['data', 'a\0b', 'binary'], ['large.md', Buffer.alloc(2 ** 21 + 1, 65), 'binary'],
    ['review.md', 'hello', 'markdown'], ['app.ts', 'run()', 'text'],
  ] as const) {
    const file = await f.files.open({ href: f.write('project/' + name, bytes) })
    if (!file) throw Error('missing file')
    expect(viewKind(file, false)).toBe(kind)
    expect(viewKind(file, true)).toBe(kind === 'markdown' ? 'text' : kind)
  }
})
