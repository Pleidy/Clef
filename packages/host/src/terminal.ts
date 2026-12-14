import { spawnSync } from 'node:child_process'
import { basename } from 'node:path'

// Interactive shells give each pipeline its own process group. Only inspect
// the slave belonging to this PTY, while the session leader is still present.
export function terminalGroups(pid: number, tty: string) {
  const groups = new Set([pid])
  const result = spawnSync('/bin/ps', ['-t', basename(tty), '-o', 'pid=,pgid='], { encoding: 'utf8' })
  if (result.status !== 0) return groups
  const rows = result.stdout.trim().split('\n').map(row => row.trim().split(/\s+/).map(Number))
  if (rows.some(([leader, group]) => leader === pid && group === pid)) {
    for (const [, group] of rows) if (group && group > 1) groups.add(group)
  }
  return groups
}
