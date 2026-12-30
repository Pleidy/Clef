import { views } from '../commands/queries.ts'
import type { State } from '@clef/orchestrator'
import type { Store } from '@clef/store'
import { OutputStore } from '@clef/output'
import { displayedChecks, restoreChecks } from '../session-features/checks.ts'
import { turnVerification, type TurnData } from '../session-features/state.ts'
import { mkdtempDisposableSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { attentionFor } from '@clef/contracts'
import { expect, it } from 'vitest'
import { evidence } from '../commands/provider.ts'
import { recentAgentLog } from './index.ts'

it('only counts recent regular log files under the home .gemini directory', () => {
  using root = mkdtempDisposableSync(join(tmpdir(), 'clef-agent-'))
  const home = realpathSync(root.path)
  const dir = join(home, '.gemini')
  mkdirSync(dir)
  const file = join(dir, 'log')
  const outside = join(home, 'other')
  writeFileSync(file, '')
  writeFileSync(outside, '')
  symlinkSync(outside, join(dir, 'link'))
  const now = Date.now()
  expect(recentAgentLog([outside, join(dir, 'link'), join(dir, 'missing')], now, home)).toBe(false)
  expect(recentAgentLog([undefined, pathToFileURL(file).href], now, home)).toBe(true)
  expect(recentAgentLog([file], now + 301000, home)).toBe(false)
})

it('keeps reproduction failures as evidence without a failed check or reminder', () => {
  const log = evidence()
  log.observe({ method: 'item/completed', params: { item: { type: 'commandExecution', id: 'c', command: 'pytest',
    status: 'failed', exitCode: 1, durationMs: 81, aggregatedOutput: 'failed assertion' } } })
  const result = log.result(true, 'ok')
  expect(result.summary).toBe('ok')
  expect(log.result(false, '已定位问题', 'authentication_failed').summary).toBe('authentication_failed')
  expect(log.result(false, '已定位问题').summary).toBe('已定位问题')
  expect(log.result(false, '').summary).toBe('执行失败')
  expect(result.verification?.evidence).toMatchObject([{ result: 'failed', durationMs: 81 }])
  expect(attentionFor({ state: 'completed', checks: result.checks }).phase).toBe('completed')
})

it('tracks agy writes and requires exit evidence', () => {
  const log = evidence()
  const step = (step_index: number, tool_name: string, parameters: object, output?: string) =>
    log.observe({ event: 'step_update', step_update: { step_index, step_type: 'tool', state: 'DONE', tool_info: { tool_name, parameters, output } } })
  expect(step(0, 'write_file', { Path: 'demo.ts' })).toEqual(['demo.ts'])
  step(1, 'run_command', { CommandLine: 'npm test' }, 'Tests passed')
  expect(log.result(true, 'all green').verification?.reason).toBe('unknown')
  step(2, 'run_command', { CommandLine: 'npm test' }, 'Duration: 1.5s\nCommand exited with code 0.\nOK')
  expect(log.result(true, '').checks).toBe('passed')
})

it.each([
  ['Command exited with code 0.\nOK', 'passed'],
  ['Duration: 2s\nCommand exited with code 1.\nError', 'failed'],
  ["The tool's output was truncated…", 'unknown'],
  ['Command was terminated by signal or canceled.', 'unknown'],
  ['Exit code: 0', 'unknown'],
])('reads agy exit headers from %s', (output, result) => {
  const log = evidence()
  log.observe({ event: 'step_update', step_update: { step_index: 1, step_type: 'tool', state: 'DONE',
    tool_name: 'run_command', tool_info: { parameters: { CommandLine: 'pnpm test' }, output } } })
  expect(log.result(true, '').verification?.evidence[0]?.result).toBe(result)
})

it.each([
  [undefined, false, 'done', 'passed'],
  [false, false, 'done', 'passed'],
  [true, false, 'Error', 'failed'],
  [false, true, 'done', 'unknown'],
  [undefined, false, 'Command running in background with ID: job', 'unknown'],
  [false, false, [{ type: 'text', text: 'Running in the background' }], 'unknown'],
] as const)('uses Claude Bash foreground completion %s %s %s', (is_error, run_in_background, content, result) => {
  const log = evidence()
  log.observe({ message: { content: [{ type: 'tool_use', id: 'c', name: 'Bash', input: { command: 'pnpm test', run_in_background } }] } })
  log.observe({ message: { content: [{ type: 'tool_result', tool_use_id: 'c', is_error, content }] } })
  expect(log.result(true, '').verification?.evidence[0]?.result).toBe(result)
})

it('persists shell edits even without a file artifact', () => {
  const log = evidence()
  log.observe({ method: 'item/completed', params: { item: { type: 'commandExecution', id: 'c', command: 'cp a b', exitCode: 0 } } })
  expect(log.result(true, '').verification?.reason).toBe('none')
})

it('keeps network diagnostics scoped to the failed command without publishing log contents', () => {
  const log = evidence()
  const run = (id: string, command: string, exitCode: number, aggregatedOutput = '') =>
    log.observe({ method: 'item/completed', params: { item: { type: 'commandExecution', id, command, exitCode, aggregatedOutput } } })
  run('edit', 'cp a b', 0)
  run('a', 'bash scripts/package.sh', 1, 'private-host: Client network socket disconnected before secure TLS connection was established')
  const failed = log.result(true, '').verification
  expect(failed?.failure).toMatchObject({ kind: 'package', network: true, exitCode: 1 })
  expect(JSON.stringify(failed)).not.toContain('private-host')
  run('b', 'bash scripts/package.sh', 0)
  run('c', 'pnpm test', 2)
  expect(log.result(true, '').verification?.failure).toEqual({ kind: 'test', exitCode: 2 })
})

it('replays complete legacy check evidence for display only and preserves incomplete failures', async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), 'clef-checks-'))
  const store = new OutputStore(join(root.path, 'outputs'), 0)
  await store.open('turn')
  const lines = ['cp a b', 'pnpm check:artifacts && bash scripts/package.sh', 'bash scripts/package.sh']
    .map((command, i) => JSON.stringify({ method: 'item/completed', params: { item: {
      type: 'commandExecution', id: String(i), command, exitCode: i === 1 ? 1 : 0,
    } } }))
  await store.append('turn', Buffer.from(lines.join('\n') + '\n'))
  await store.close('turn')
  const turn = { turnId: 'turn', attemptId: 'attempt', outcome: { checks: 'failed' }, verification: {
    checks: 'failed', reason: 'failed', evidence: [{ command: 'pnpm check:artifacts', exitCode: 1, result: 'failed' }],
  } } as TurnData
  const incomplete = structuredClone(turn)
  incomplete.verification!.evidence.push({ command: 'pnpm test', exitCode: 1, result: 'failed' })
  const storeView = { events: async () => [{ seq: 1, payload: { type: 'turnChanged', turn: structuredClone(turn) } }] } as unknown as Store
  const query = { type: 'agent.query', requestId: 'q', query: { kind: 'view', attemptId: 'attempt' } } as const
  const state = { turns: { turn } } as unknown as State
  const cached = await views(storeView, {}).query(query, state, () => undefined)
  expect(cached.events?.find(e => e.kind === 'check')?.state).toBe('failed')
  await restoreChecks(root.path, [turn, incomplete])
  const resumed = await views(storeView, {}).query({ ...query, query: { ...query.query, cursor: cached.cursor } }, state, () => undefined)
  expect(resumed.snapshot).toBe(true)
  expect(resumed.events?.find(e => e.kind === 'check')?.state).toBe('not-run')
  expect(displayedChecks(turn)).toBe('not-run')
  expect(turnVerification(turn)?.reason).toBe('unknown')
  expect(turn.outcome?.checks).toBe('failed')
  expect(displayedChecks(incomplete)).toBe('failed')
})
