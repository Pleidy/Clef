import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { loadavg } from 'node:os'
import { setImmediate } from 'node:timers/promises'
import { bundleId } from '@clef/product'

export interface ProcessIdentity {
  pid: number
  startedAt: string
}

interface Registration {
  kind: 'group' | 'detached'
  pid: number
  startedAt?: string
}

// Query only registered groups/PIDs. An inaccessible process isn't a dead one.
function inspect({ kind, pid }: Registration): ProcessIdentity[] | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) return undefined
  const group = kind === 'group'
  const result = spawnSync('/bin/ps', [
    group ? '-g' : '-p', String(pid), '-o', 'pid=,pgid=,stat=,lstart=',
  ], { encoding: 'utf8', env: { LC_ALL: 'C', TZ: 'UTC' } })
  if (result.status !== 0) {
    try {
      process.kill(group ? -pid : pid, 0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return []
    }
    return undefined
  }
  const members: ProcessIdentity[] = []
  for (const line of result.stdout.trim().split('\n')) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/)
    if (!match) return undefined
    if (Number(match[group ? 2 : 1]) !== pid || match[3]!.startsWith('Z')) continue
    members.push({ pid: Number(match[1]), startedAt: match[4]! })
  }
  return members
}

export class ProcessRegistry {
  readonly owner: string
  readonly runId: string
  private readonly registrations = new Set<Registration>()
  private readonly verifiedGroups = new Set<Registration>()
  private peakProcesses = 0
  private peakLoad = 0

  constructor(owner: string, runId = bundleId + '.' + randomUUID()) {
    this.owner = owner
    this.runId = runId
  }

  registerGroup(pid: number, startedAt?: string) {
    return this.register({ kind: 'group', pid, startedAt })
  }

  registerDetached(pid: number, startedAt?: string) {
    return this.register({ kind: 'detached', pid, startedAt })
  }

  private register(entry: Registration) {
    entry.startedAt ??= inspect(entry)?.find(p => p.pid === entry.pid)?.startedAt
    this.registrations.add(entry)
    this.sample()
    return { ...entry }
  }

  private measure() {
    const targets: number[] = []
    const live = new Set<number>()
    const unknown: Registration[] = []
    for (const entry of this.registrations) {
      const members = inspect(entry)
      if (members?.length === 0) {
        this.registrations.delete(entry)
        this.verifiedGroups.delete(entry)
        continue
      }
      const leader = members?.find(p => p.pid === entry.pid)
      const verified = leader ? leader.startedAt === entry.startedAt : this.verifiedGroups.has(entry)
      if (!members || !verified) {
        unknown.push({ ...entry })
        continue
      }
      // A process group can outlive its original leader.
      if (entry.kind === 'group') this.verifiedGroups.add(entry)
      targets.push(entry.kind === 'group' ? -entry.pid : entry.pid)
      for (const member of members) live.add(member.pid)
    }
    this.peakProcesses = Math.max(this.peakProcesses, live.size)
    this.peakLoad = Math.max(this.peakLoad, loadavg()[0]!)
    return { targets, report: {
      owner: this.owner, runId: this.runId, peakProcesses: this.peakProcesses,
      peakLoad: this.peakLoad, residualProcesses: live.size, unknown,
      status: unknown.length ? '未知' : live.size ? '残留' : '已清理',
    } }
  }

  sample() {
    return this.measure().report
  }

  async cleanup() {
    const { targets } = this.measure()
    for (const target of targets) {
      try {
        process.kill(target, 'SIGKILL')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
      }
    }
    // Allow the event loop to reap direct children before the final snapshot.
    if (targets.length) await setImmediate()
    return this.sample()
  }
}
