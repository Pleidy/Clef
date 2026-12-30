import { mkdirSync, mkdtempDisposableSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { fillMaster } from '../src/server.ts'

it('prefers the current Claude parent across clear and keeps an explicit master', async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), 'clef-parent-'))
  vi.stubEnv('CLEF_PARENT_ATTEMPT', undefined)
  vi.stubEnv('HOME', home.path)
  vi.stubEnv('CLAUDE_CODE_SESSION_ID', 'stale')
  vi.stubEnv('CLAUDE_CODE_HOST_SESSION_ID', 'local_old')
  try {
    const dir = join(home.path, '.claude/sessions')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, process.ppid + '.json')
    writeFileSync(file, JSON.stringify({ sessionId: 'current', hostSessionId: 'local_new' }))
    for (const name of ['agent_start', 'agent_run', 'agent_review', 'agent_batch', 'agent_wait']) {
      const args = {}
      await fillMaster(name, args)
      expect(args).toEqual(name === 'agent_wait' ? {} : { master_session_id: 'local_new' })
    }
    for (const child of [{ parent_attempt_id: 'parent' }, {}]) {
      if (!child.parent_attempt_id) vi.stubEnv('CLEF_PARENT_ATTEMPT', 'parent')
      await fillMaster('agent_start', child)
      expect(child).not.toHaveProperty('master_session_id')
    }
    vi.stubEnv('CLEF_PARENT_ATTEMPT', '')
    const explicit = { master_session_id: 'original' }
    await fillMaster('agent_run', explicit)
    expect(explicit.master_session_id).toBe('original')
    writeFileSync(file, JSON.stringify({ sessionId: 'current' }))
    const next = {}
    await fillMaster('agent_start', next)
    expect(next).toEqual({ master_session_id: 'current' })
    rmSync(file)
    const fallback = {}
    await fillMaster('agent_review', fallback)
    expect(fallback).toEqual({ master_session_id: 'local_old' })
  } finally { vi.unstubAllEnvs() }
})
