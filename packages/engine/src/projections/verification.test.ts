import { mkdtempDisposableSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { attentionFor } from '@clef/contracts'
import { expect, it } from 'vitest'
import { evidence } from '../commands/provider.ts'
import { recentAgentLog } from './index.ts'

it('only counts recent regular log files under the home .gemini directory', () => {
  using root = mkdtempDisposableSync('/tmp/clef-agent-')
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
  log.observe({ method: 'item/completed', params: { item: { type: 'commandExecution', id: 'c', command: 'pytest', exitCode: 1, durationMs: 81 } } })
  const result = log.result(true, 'ok')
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
