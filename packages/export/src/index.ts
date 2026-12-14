import { copyFile, mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, join, relative, resolve } from 'node:path'
import { save } from './archive.ts'

export { save } from './archive.ts'

export type Tool = { name: string; status?: string; input?: string; output?: string }
export type Transcript = {
  sessionId: string
  title: string
  provider?: string
  turns: {
    turnId: string
    status: string
    startedAt?: number
    endedAt?: number
    prompt: string
    steers?: { messageId: string; prompt: string }[]
    reply?: string
    exchanges: { question: string; answer?: string }[]
    tools?: Tool[]
    attachments?: string[]
  }[]
}

async function* files(root: string, prefix = ''): AsyncGenerator<string> {
  for (const item of await readdir(join(root, prefix), { withFileTypes: true })) {
    const name = join(prefix, item.name)
    if (item.isDirectory()) {
      yield name + '/'
      yield* files(root, name)
    } else if (item.isFile()) yield name
  }
}

async function attachment(root: string, id: string, slot: number, directory?: string) {
  const base = await realpath(root)
  const file = await realpath(resolve(base, id))
  const key = relative(base, file)
  if (!key || key === '..' || key.startsWith('../')) throw new Error('invalid-attachment')
  const name = basename(key)
  const info = await stat(file)
  if (directory) {
    // Each reference has a separate slot so duplicate names stay intact.
    const folder = join(directory, 'attachments', String(slot))
    await mkdir(folder, { recursive: true })
    const destination = join(folder, name)
    if (info.isDirectory()) {
      await mkdir(destination)
      for await (const entry of files(file)) {
        if (entry.endsWith('/')) await mkdir(join(destination, entry))
        else await copyFile(join(file, entry), join(destination, entry))
      }
    } else await copyFile(file, destination)
    const href = encodeURIComponent(name).replaceAll('(', '%28').replaceAll(')', '%29')
    return { id, name, link: 'attachments/' + slot + '/' + href + (info.isDirectory() ? '/' : '') }
  }
  if (!info.isDirectory()) return { id, name, encoding: 'base64', data: await readFile(file, 'base64') }
  const entries = []
  for await (const entry of files(file)) {
    entries.push(entry.endsWith('/') ? { name: entry, directory: true }
      : { name: entry, encoding: 'base64', data: await readFile(join(file, entry), 'base64') })
  }
  return { id, name, entries }
}

export async function exportSession(session: Transcript, root: string, path: string, format: 'markdown' | 'json') {
  const zip = format === 'markdown' && session.turns.some(turn => turn.attachments?.length)
  return save(path, zip, async directory => {
    let slot = 0
    const turns = []
    for (const turn of session.turns) {
      const { attachments, ...record } = turn
      const items = []
      for (const id of attachments ?? []) items.push(await attachment(root, id, ++slot, zip ? directory : undefined))
      turns.push({ ...record, ...(attachments && { attachments: items }) })
    }
    if (format === 'json') return JSON.stringify({ ...session, turns }, null, 2) + '\n'
    const sections = ['# ' + session.title, session.provider]
    for (const [i, turn] of turns.entries()) {
      sections.push('## 第 ' + (i + 1) + ' 轮', '### 用户消息', turn.prompt)
      for (const item of turn.attachments ?? []) {
        const label = item.name.replace(/[\\[\]]/g, '\\$&').replace(/[\r\n]/g, ' ')
        sections.push('- [' + label + '](' + item.link + ')')
      }
      for (const steer of turn.steers ?? []) sections.push('### 插话', steer.prompt)
      for (const { question, answer } of turn.exchanges) {
        sections.push('### 提问', question)
        if (answer) sections.push('### 用户消息', answer)
      }
      for (const tool of turn.tools ?? []) {
        const text = [tool.input, tool.output].filter(Boolean).join('\n\n')
        const fence = '`'.repeat([...text.matchAll(/`+/g)].reduce((n, match) => Math.max(n, match[0].length + 1), 3))
        sections.push('#### ' + [tool.name, tool.status].filter(Boolean).join(' · '), fence + 'text\n' + text + '\n' + fence)
      }
      if (turn.reply) sections.push('### 回复', turn.reply)
    }
    const markdown = sections.filter(Boolean).join('\n\n') + '\n'
    if (!zip) return markdown
    await writeFile(join(directory, 'session.md'), markdown)
  })
}
