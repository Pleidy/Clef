import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { checkoutBranch, followBranch } from './repository.ts'

it('reads HEAD from the selected worktree, including from a project subdirectory', async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), 'phone-branch-'))
  const repo = join(root.path, 'main')
  const linked = join(root.path, 'linked')
  const git = (cwd:string, ...args:string[]) => execFileSync('git', args, { cwd })
  expect(await checkoutBranch(root.path)).toBeUndefined()
  git(root.path, 'init', '-q', '-b', 'main', repo)
  expect(await checkoutBranch(repo)).toBe('main')
  git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'base', '--allow-empty', '--no-gpg-sign')
  git(repo, 'worktree', 'add', '-q', '-b', 'fix/插话', linked)
  const sub = join(linked, 'sub')
  mkdirSync(sub)
  expect(await checkoutBranch(sub)).toBe('fix/插话')
  expect(await checkoutBranch(repo)).toBe('main')
  git(linked, 'switch', '-q', '--detach')
  expect(await checkoutBranch(sub)).toBeUndefined()
})

it('updates only when the visible branch changes and stops on unsubscribe', async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), 'phone-branch-'))
  const git = (...args:string[]) => execFileSync('git', args, { cwd:root.path })
  git('init', '-q', '-b', 'first')
  vi.useFakeTimers()
  const send = vi.fn()
  const stop = followBranch(() => root.path, send)
  try {
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('first'))
    git('symbolic-ref', 'HEAD', 'refs/heads/fix/second')
    await vi.advanceTimersByTimeAsync(3000)
    await vi.waitFor(() => expect(send).toHaveBeenLastCalledWith('fix/second'))
    await vi.advanceTimersByTimeAsync(3000)
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
    expect(send).toHaveBeenCalledTimes(2)
    stop()
    expect(vi.getTimerCount()).toBe(0)
  } finally { stop(); vi.useRealTimers() }
})
