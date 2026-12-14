import { randomUUID } from 'node:crypto'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import { basename, join } from 'node:path'
import type { TerminalCommand, TerminalEvent, TerminalTab } from '@clef/contracts'
import type { HostMessage, Request, Watermark } from '@clef/host'

type Push = (event: TerminalEvent) => void
type Tab = {
  info: TerminalTab
  inputSeq: number
  end: number
  retained: number
  chunks: Buffer[]
  pending: PromiseWithResolvers<void>[]
  watchers: Set<Push>
}
const capacity = 4 * 1024 * 1024
const address = (directory: string) => join(directory, 'terminal-host')

export async function recoverTerminals<T>(directory: string, connect: (path: string) => Promise<T>) {
  try {
    return await connect(await readFile(address(directory), 'utf8'))
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT' && code !== 'ECONNREFUSED') throw error
  }
}

// PTYs share the provider host. Its unacknowledged 4 MiB tail also reconstructs
// our in-memory replay window when a new writer claims the host after an update.
export function terminalPool(directory: string, path: string, send: (request: Request) => void, generation: () => number) {
  const tabs = new Map<string, Tab>()
  const listeners = new Set<Push>()
  const live = () => [...tabs.values()].filter(t => !t.info.exit)
  const list = () => [...tabs.values()].map(tab => tab.info)

  function add(info: TerminalTab, inputSeq = 0): Tab {
    const tab: Tab = { info, inputSeq, end: 0, retained: 0, chunks: [], pending: [], watchers: new Set() }
    tabs.set(info.id, tab)
    return tab
  }
  function restore({ id, pid, inputSeq, terminal }: Watermark) {
    if (terminal) add({ ...terminal, id, pid, shell: basename(terminal.shell) }, inputSeq)
  }
  function disconnect() {
    for (const tab of live()) {
      for (const pending of tab.pending) pending.reject(new Error('Host disconnected'))
      for (const push of listeners) push({ kind: 'exit', id: tab.info.id, offset: tab.end, code: null, signal: null })
    }
    tabs.clear()
    listeners.clear()
  }

  function receive(message: Extract<HostMessage, { id?: string }>) {
    const id = message.id
    const tab = id && tabs.get(id)
    if (!tab || !id) return false
    switch (message.type) {
      case 'spawned':
        tab.info.pid = message.pid
        tab.pending.shift()!.resolve()
        break
      case 'inputAccepted':
      case 'resized':
        tab.pending.shift()!.resolve()
        break
      case 'error':
        tab.pending.shift()?.reject(new Error(message.reason))
        if (message.reason === 'spawnFailed') tabs.delete(id)
        break
      case 'data': {
        const bytes = Buffer.from(message.data, 'base64')
        if (tab.end !== message.offset) tab.retained = tab.chunks.length = 0
        tab.chunks.push(bytes)
        tab.end = message.offset + bytes.length
        tab.retained += bytes.length
        while (tab.retained > capacity) {
          const first = tab.chunks[0]
          const drop = Math.min(tab.retained - capacity, first.length)
          if (first.length === drop) tab.chunks.shift()
          else tab.chunks[0] = first.subarray(drop)
          tab.retained -= drop
        }
        for (const push of tab.watchers) push({ kind: 'output', id, offset: message.offset, data: message.data })
        break
      }
      case 'exit': {
        const { offset, code, signal, seq } = message
        tab.info.exit = { code, signal }
        send({ type: 'ack', generation: generation(), id, offset, seq })
        for (const push of listeners) push({ kind: 'exit', id, offset, code, signal })
        for (const pending of tab.pending) pending.resolve()
        tab.pending.length = 0
        if (!live().length) void unlink(address(directory)).catch(() => {})
      }
    }
    return true
  }

  function detach(push: Push) {
    listeners.delete(push)
    for (const tab of tabs.values()) tab.watchers.delete(push)
  }

  async function execute(action: TerminalCommand, push: Push, project?: string) {
    const gen = generation()
    if (action.kind === 'list') return list()
    if (action.kind === 'open') {
      const { cols, rows } = action
      const { HOME = homedir(), PATH = '/usr/bin:/bin', SHELL = userInfo().shell!, LANG = 'en_US.UTF-8' } = process.env
      const cwd = project ?? HOME
      const id = randomUUID()
      await writeFile(address(directory), path, { mode: 0o600 })
      const tab = add({ id, pid: 0, shell: basename(SHELL), cols, rows, cwd })
      const spawned = Promise.withResolvers<void>()
      tab.pending.push(spawned)
      send({ type: 'spawn', id, generation: gen, mode: 'pty', file: SHELL, args: ['-l'], cwd, cols, rows,
        env: { HOME, PATH, SHELL, LANG, TERM: 'xterm-256color', COLORTERM: 'truecolor' } })
      await spawned.promise
      return list()
    }
    if (action.kind === 'watch') {
      detach(push)
      if (!action.id) return
      listeners.add(push)
      const tab = tabs.get(action.id)
      if (!tab) throw new Error('Unknown terminal')
      tab.watchers.add(push)
      if (action.offset < tab.end) {
        const tail = Buffer.concat(tab.chunks)
        const offset = Math.max(action.offset, tab.end - tail.length)
        push({ kind: 'output', id: action.id, offset, data: tail.subarray(offset - tab.end).toString('base64') })
      }
      if (tab.info.exit) push({ kind: 'exit', id: action.id, offset: tab.end, ...tab.info.exit })
      return
    }
    const { id } = action
    const tab = tabs.get(id)
    if (action.kind === 'close') {
      if (tab && !tab.info.exit) {
        const exited = Promise.withResolvers<void>()
        tab.pending.push(exited)
        send({ type: 'stop', generation: gen, id })
        await exited.promise
      }
      tabs.delete(id)
      return list()
    }
    if (!tab || tab.info.exit) throw new Error('Terminal exited')
    const accepted = Promise.withResolvers<void>()
    tab.pending.push(accepted)
    if (action.kind === 'input') {
      send({ type: 'input', generation: gen, id, inputSeq: ++tab.inputSeq, data: Buffer.from(action.data).toString('base64') })
    } else {
      const { cols, rows } = action
      send({ type: 'resize', generation: gen, id, cols, rows })
      await accepted.promise
      Object.assign(tab.info, { cols, rows })
    }
    await accepted.promise
  }
  return { restore, receive, detach, execute, disconnect, live }
}
