import { fileURLToPath } from 'node:url'
import type { Route } from '../ports'
import { scheme } from '../resources'

export function parseRoute(raw: string): Route | undefined {
  const prefix = scheme + '://'
  if (!raw.startsWith(prefix)) return
  const path = raw.slice(prefix.length)
  if (path === 'settings' || path === 'updates' || path === 'terminal') return { panel: path }
  const session = /^session\/([\w-]+)(?:\?turn=([\w-]+))?$/.exec(path)
  if (session) return { panel: 'session', sessionId: session[1], turnId: session[2] }
  const decision = /^decision\/([\w-]+)$/.exec(path)
  if (decision) return { panel: 'inbox', resultId: decision[1] }
}

export function localFile(href: string) {
  try {
    const url = new URL(href)
    if (url.protocol !== 'file:' || url.host || url.search || url.username || url.password) return
    const path = fileURLToPath(url)
    if (!path.includes('\0')) return path
  } catch { return }
}
