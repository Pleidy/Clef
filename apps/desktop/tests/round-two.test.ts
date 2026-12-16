import { createHash, randomUUID } from 'node:crypto'
import { linkSync, mkdirSync, mkdtempDisposableSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ProviderCapabilities, SessionSummary } from '@clef/contracts'
import { AccessChoice, allowedExecution } from '@clef/desktop-ui'
import { expect, it } from 'vitest'
import { previewExternalImage, previewImage } from '../src/main/attachment-preview'
import { Overview } from '../src/renderer/model'
import { navigationRoots } from '../src/renderer/tree'

it('lists an active root once even when its most recent run has stopped', () => {
  const row: SessionSummary = {
    run: 'first', provider: 'codex', state: 'running', title: '任务', session: 'one', attempt: 'a1',
    origin: 'main', projectId: '/tmp/project', turnId: 't1', pending: 0, checkpoint: 'none', merge: 'unavailable'
  }
  const model = new Overview()
  const masterSessionId = 'external'
  const first = { masterSessionId, run: 'first', total: 2, completed: 0 }
  model.apply({ kind: 'projection', session: null, reset: true, items: [
    { revision: 1, item: { kind: 'orchestrationRun', value: first } },
    { revision: 1, item: { kind: 'orchestrationRun', value: { ...first, run: 'second', total: 1, completed: 1 } } }
  ] })
  const roots = navigationRoots(model.tree([
    { ...row, masterSessionId }, { ...row, masterSessionId, session: 'two' },
    { ...row, masterSessionId, session: 'three', run: 'second', state: 'completed' },
    { ...row, session: 'copy', reused: true }, { ...row, session: 'review', state: 'completed', pending: 1 }
  ]))
  expect(roots.filter(r => r.running).map(r => r.route)).toEqual([{ panel: 'master', masterSessionId, runId: 'first' }])
  expect(roots.filter(r => !r.running).map(r => r.id)).toEqual(['review'])
})

it.each(['plan', 'read-only'])('preserves %s without offering it or selecting a stronger permission', mode => {
  const caps: ProviderCapabilities = {
    routeId: 'codex', route: { kind: 'native', driver: 'codex', transport: 'app-server' },
    features: [], permissionModes: ['full-access', 'ask']
  }
  expect(allowedExecution(caps, { routeId: 'codex', permissionMode: mode }).permissionMode).toBe(mode)
  const html = renderToStaticMarkup(createElement(AccessChoice, {
    values: ['full-access', 'read-only', 'plan'], value: mode, change: () => {}
  }))
  expect(html.match(/role="menuitemradio"/g)).toHaveLength(3)
  expect(html).not.toContain('aria-checked="true"')
})

it('checks the draft image digest, file type and path and rejects links', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-preview-'))
  const id = randomUUID()
  mkdirSync(join(dir.path, id))
  const ref = id + '/sample.png'
  const png = Buffer.from('89504e470d0a1a0a', 'hex')
  writeFileSync(join(dir.path, ref), png)
  const digest = createHash('sha256').update(png).digest('hex')
  await expect(previewImage(dir.path, ref, true, digest)).resolves.toBe('data:image/png;base64,' + png.toString('base64'))
  await expect(previewImage(dir.path, ref, true, '0'.repeat(64))).rejects.toThrow('attachment-mismatch')
  await expect(previewImage(dir.path, '../' + ref, true)).rejects.toThrow('invalid-attachment')
  symlinkSync('sample.png', join(dir.path, id, 'link.png'))
  await expect(previewImage(dir.path, id + '/link.png', true)).rejects.toThrow('invalid-attachment')
  writeFileSync(join(dir.path, ref), 'unrelated')
  await expect(previewImage(dir.path, ref, true)).rejects.toThrow('unsupported-image')
})

it('limits external previews to single-link images inside the session upload directory', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-external-preview-'))
  const id = randomUUID()
  const uploads = join(dir.path, id, '.user_uploaded')
  mkdirSync(uploads, { recursive: true })
  const png = Buffer.from('89504e470d0a1a0a', 'hex')
  writeFileSync(join(uploads, 'one.png'), png)
  await expect(previewExternalImage(dir.path, id, 'one.png', true)).resolves.toBe('data:image/png;base64,' + png.toString('base64'))
  await expect(previewExternalImage(dir.path, 'invalid', 'one.png', true)).rejects.toThrow('invalid-attachment')
  await expect(previewExternalImage(dir.path, id, '../one.png', true)).rejects.toThrow('invalid-attachment')
  symlinkSync('one.png', join(uploads, 'link.png'))
  await expect(previewExternalImage(dir.path, id, 'link.png', true)).rejects.toThrow('invalid-attachment')
  linkSync(join(uploads, 'one.png'), join(uploads, 'hard.png'))
  await expect(previewExternalImage(dir.path, id, 'hard.png', true)).rejects.toThrow('invalid-attachment')
})
