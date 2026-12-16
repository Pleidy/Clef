import { linkSync, mkdirSync, mkdtempDisposableSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, vi } from 'vitest'
import type { NativeHistorySession } from '@clef/contracts'
import type { SessionRow } from '../src/ports'
import { localFiles, previewResponse } from '../src/main/local-file'
import { imageHref, viewKind } from '../src/renderer/file-viewer'

function fixture(drivers: NativeHistorySession['driver'][] = []) {
  const tmp = mkdtempDisposableSync('/tmp/clef-files-')
  const root = realpathSync(tmp.path)
  const project = join(root, 'project')
  const reveal = vi.fn()
  const summaries = new Map([['s', { projectId: project } as SessionRow]])
  const files = localFiles(join(root, 'data'), join(root, 'brain'), summaries, async command => {
    if (command.kind !== 'detail' || !drivers.includes(command.driver)) return { kind: 'error', code: 'unknown-native-session' }
    const session: NativeHistorySession = { driver: command.driver, nativeId: command.nativeId, title: '', cwd: join(root, 'external'),
      origin: 'unknown', writer: null, updatedAt: 0 }
    return { kind: 'detail', session, messages: [], next: null }
  }, reveal)
  function write(path: string, value: string | Buffer = 'content') {
    const file = join(root, path)
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, value)
    return pathToFileURL(file).href
  }
  return { [Symbol.dispose]: () => tmp.remove(), files, project, root, write, reveal }
}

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
