import { evaluateExits, exitRules, queryExits } from '@clef/provider-admin'
import { systemClock, type Clock } from '@clef/wire'
import type { ProviderAdmin } from '../provider-admin/index.ts'

type Member = {
  route: string
  idle: boolean
  failures: number
  stop(reason: 'exit-changed' | 'exit-lost'): void
}

export function exitMonitor(network: ProviderAdmin['exitNetwork'], clock: Clock = systemClock) {
  const groups = new Map<string, ReturnType<typeof group>>()

  function group(key: string, env: Record<string, string>) {
    const members = new Set<Member>()
    let cancel: (() => void) | undefined
    let delay = 0
    let checking = false

    function schedule() {
      if (!members.size) {
        cancel?.()
        groups.delete(key)
        return
      }
      if (checking) return
      const next = Math.min(...Array.from(members, m => m.failures ? 10_000 : m.idle ? 300_000 : 60_000))
      if (cancel && delay === next) return
      cancel?.()
      delay = next
      cancel = clock.schedule(delay, check)
    }

    async function check() {
      checking = true
      cancel = undefined
      const batch = [...members]
      const exits = await queryExits(env, true)
      for (const member of batch) {
        if (!members.has(member)) continue
        let allowed: boolean | undefined
        try {
          const guard = exitRules(network(member.route))
          allowed = evaluateExits(guard, exits).allowed
        } catch (error) {
          if ((error as Error).message === 'exit-required') allowed = false
        }
        if (allowed) member.failures = 0
        else if (allowed === false) member.stop('exit-changed')
        else if (++member.failures === 3) member.stop('exit-lost')
      }
      checking = false
      if (members.size) schedule()
    }

    return {
      add(member: Member) {
        members.add(member)
        schedule()
        return () => { if (members.delete(member)) schedule() }
      },
      close() { cancel?.(); members.clear() },
    }
  }

  return {
    watch(route: string, env: Record<string, string>, idle: boolean, stop: Member['stop']) {
      const key = JSON.stringify(env, Object.keys(env).sort())
      if (!groups.has(key)) groups.set(key, group(key, env))
      return groups.get(key)!.add({ route, idle, stop, failures: 0 })
    },
    close() {
      for (const group of groups.values()) group.close()
      groups.clear()
    },
  }
}
