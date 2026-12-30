import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser'
import { parse as toml } from 'smol-toml'
import { Driver, type AdminResult, type Counts } from '@clef/contracts'

import { claudeSessionInstructions, productName, mcpName as integrationId } from '@clef/product'
export { productName, integrationId }
const skillName = integrationId + '-orchestration'
export function statusText(counts: Counts, parentAttempt?: string) {
  return [productName, parentAttempt ? '子会话' : '主会话', '运行 ' + counts.running, '待处理 ' + counts.needsYou].join(' · ')
}

type Options = { home: string, directory: string, node: string, mcp: string, status: string, skill: string,
  env?: NodeJS.ProcessEnv, openCodeV2?: boolean }
type Change = Extract<AdminResult, { kind: 'preview' }>['changes'][number]
type FileEdit = { path: string, before: string | null, after: string | null, mode: number, entry: string }
type Updates = Extract<AdminResult, { kind: 'integrationUpdates' }>
type EntryReader = (source: string) => unknown
type Managed = (path: string, text: string, extract?: EntryReader) => boolean
const digest = (text: string) => createHash('sha256').update(text).digest('hex')

// Some early installations predate the transaction log. Only replace exact
// published templates, including the Claude-specific session link variants.
const legacySkills = new Set([
  'a99407b4c0e175d9424bce20c407f45cff026a82016351a20fa5c7f10979622b',
  'f75765c82f5aa76a886ed35c66a5cc3ea18da31808db791fc652b0b0025e48d7',
  '63bf822a7302b6b1fca364de1427e0ab4cc3f99fb111d831440ba6cefbfc85ec',
  '34f01929eef2d624e7f061a1f158ad5d55ae980d0325db2051880febb96a2b49',
  '6d6d23eb81e0771e10dbe48ea19a78fdc8ed49cd18232e5cbcb85beda06826ad',
  'ae9206e004e9c8a8b5d911e0ef020783ae505df6c9f787bda1f54b823ff5500f',
  '642b059755d67dded0432f537a0305f97290f067f8a0e681d57353285fba60fb',
])
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"
const read = (path: string) => existsSync(path) ? readFileSync(path, 'utf8') : null

export class IntegrationError extends Error {}

function jsonConfig(text: string) {
  const errors: ParseError[] = []
  const value = parse(text, errors, { allowTrailingComma: true })
  if (errors.length || !value || typeof value !== 'object' || Array.isArray(value)) throw new IntegrationError('invalid-config')
  return value
}

function prepare(options: Options, driver: Driver, enabled: boolean, managed?: Managed) {
  const { home, directory, node, mcp, status, skill, env = {} } = options
  const changes: Change[] = []
  const edits: FileEdit[] = []
  const inputs: (string | null)[] = []
  const templates: unknown[] = []
  const state = { driver, mcp: false, skill: false, statusLine: false, extension: false }
  const launcher = { command: node, args: [mcp], env: { CLEF_DATA_DIR: directory, CLEF_CALLER: driver } }
  const pi = { ...launcher, exposure: 'direct', timeout: 43200 }
  const id = integrationId

  function edit(file: string, entry: 'mcp' | 'skill' | 'statusLine' | 'extension',
    change: (text: string | null) => { owned: boolean, conflict?: boolean, after: string | null }, extract?: EntryReader) {
    const path = existsSync(file) ? realpathSync(file) : file
    const before = read(path)
    const { owned, conflict, after } = change(before)
    state[entry] = owned
    // Updates never re-enable removed integrations or optional components.
    if (managed && !owned && !conflict) return
    const customized = managed && owned && before !== null && before !== after && !managed(path, before, extract)
    const action = conflict || customized ? 'conflict' : before === after ? 'unchanged' : enabled ? 'add' : 'remove'
    changes.push({ path, entry, action })
    inputs.push(before, after)
    if (managed && action === 'add') templates.push([entry, change(null).after])
    if (action !== 'conflict' && before !== after) edits.push({ path, before, after, entry,
      mode: before === null ? 0o600 : statSync(path).mode & 0o777 })
  }
  function ours(previous: typeof launcher | undefined) {
    const entry = Array.isArray(previous?.command) ? previous.command[1] : previous?.args?.[0]
    return entry === mcp || /\/Clef\.app\/Contents\/Resources\/.*\/mcp\.js$/.test(entry ?? '') ||
      (entry ?? '').endsWith('/Clef/mcp/server.mjs')
  }
  function standalone(file: string, entry: 'skill' | 'extension', value: string) {
    edit(file, entry, before => {
      const owned = before === value || (entry === 'skill'
        ? /^name:\s*clef-orchestration\s*$/m.test(before ?? '')
        : !!before?.startsWith('export default function (pi) {\n  pi.registerMcpServer("clef", '))
      const conflict = before !== null && !owned
      return { owned, conflict, after: conflict ? before : enabled ? value : null }
    })
  }
  function json(file: string, keys: string[], value: object, entry: 'mcp' | 'statusLine' = 'mcp') {
    function extract(source: string) {
      let previous = jsonConfig(source)
      for (const key of keys) {
        if (previous === undefined) break
        if (!previous || Array.isArray(previous) || typeof previous !== 'object') throw new IntegrationError('invalid-config')
        previous = previous[key]
      }
      return previous
    }
    edit(file, entry, before => {
      const source = before?.trim() ? before : '{}\n'
      const previous = extract(source)
      const same = isDeepStrictEqual(previous, value)
      const owned = same || (entry === 'mcp' ? ours(previous) :
        typeof previous?.command === 'string' && (previous.command.includes(quote(status)) ||
          /\/Clef\.app\/Contents\/Resources\/.*\/status\.js'/.test(previous.command)))
      if (previous !== undefined && !owned) return { owned, conflict: true, after: before }
      if (enabled ? same : !owned) return { owned, after: before }
      const after = applyEdits(source, modify(source, keys, enabled ? value : undefined, {
        formattingOptions: { insertSpaces: true, tabSize: 2, eol: '\n' },
      }))
      return { owned, after }
    }, extract)
  }
  function block(file: string, content: string, occupied: (text: string) => boolean) {
    const extract = (text: string) => text.match(/^# clef:begin\r?\n[\s\S]*?^# clef:end(?:\r?\n|$)/m)?.[0]
    edit(file, 'mcp', before => {
      const text = before ?? ''
      const chunk = '# ' + id + ':begin\n' + content + '\n# ' + id + ':end\n'
      const prior = extract(text)
      const owned = !!prior
      if (!owned && (occupied(text) || text.includes('# ' + id + ':begin'))) return { owned, conflict: true, after: before }
      if (!enabled && !prior) return { owned, after: before }
      const after = prior ? text.replace(prior, () => enabled ? chunk : '') :
        text + (text && !text.endsWith('\n') ? '\n' : '') + chunk
      if (driver === 'codex') toml(after)
      return { owned, after }
    }, extract)
  }
  switch (driver) {
    case 'codex': {
      const root = env.CODEX_HOME || join(home, '.codex')
      const content = ['[mcp_servers.' + id + ']', 'command = ' + JSON.stringify(node),
        'args = ' + JSON.stringify([mcp]), 'tool_timeout_sec = 43200', '[mcp_servers.' + id + '.env]',
        ...Object.entries(launcher.env).map(([key, value]) => key + ' = ' + JSON.stringify(value))].join('\n')
      block(join(root, 'config.toml'), content, text => Object.hasOwn(Object(toml(text).mcp_servers), id))
      standalone(join(root, 'skills', skillName, 'SKILL.md'), 'skill', skill)
      break
    }
    case 'claude': {
      const root = env.CLAUDE_CONFIG_DIR || join(home, '.claude')
      json(env.CLAUDE_CONFIG_DIR ? join(root, '.claude.json') : join(home, '.claude.json'), ['mcpServers', id], { type: 'stdio', ...launcher })
      json(join(root, 'settings.json'), ['statusLine'], { type: 'command', command: [node, status, directory].map(quote).join(' ') }, 'statusLine')
      standalone(join(root, 'skills', skillName, 'SKILL.md'), 'skill', claudeSessionInstructions(skill))
      break
    }
    case 'opencode': {
      const root = env.OPENCODE_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(home, '.config'), 'opencode')
      const file = env.OPENCODE_CONFIG || join(root, existsSync(join(root, 'opencode.jsonc')) ? 'opencode.jsonc' : 'opencode.json')
      const v2 = options.openCodeV2 || Boolean(jsonConfig(read(file)?.trim() || '{}').mcp?.servers)
      json(file, v2 ? ['mcp', 'servers', id] : ['mcp', id], {
        type: 'local', command: [node, mcp], environment: launcher.env,
        ...(v2 ? { timeout: { execution: 43200000 }, protocol: 'legacy' } : { timeout: 43200000 }),
      })
      standalone(join(root, 'skills', skillName, 'SKILL.md'), 'skill', skill)
      break
    }
    case 'pi': {
      const root = env.PI_CODING_AGENT_DIR || join(home, '.pi/agent')
      json(join(root, 'mcp.json'), ['mcpServers', id], pi)
      standalone(join(root, 'skills', skillName, 'SKILL.md'), 'skill', skill)
      standalone(join(root, 'extensions', id + '.ts'), 'extension',
        'export default function (pi) {\n  pi.registerMcpServer(' + JSON.stringify(id) + ', ' + JSON.stringify(pi) + ')\n}\n')
      break
    }
    case 'gemini':
      json(join(env.GEMINI_CLI_HOME || home, '.gemini/settings.json'), ['mcpServers', id], launcher)
      break
    case 'agy': {
      const root = env.GEMINI_HOME || join(home, '.gemini')
      json(join(root, 'config/mcp_config.json'), ['mcpServers', id], launcher)
      standalone(join(root, 'skills', skillName, 'SKILL.md'), 'skill', skill)
      break
    }
    case 'dsh': {
      const row = { insert: [{ id: id + '-mcp', name: '@deepseek-ai/dsh-mcp-client',
        config: { transport: 'stdio', serverName: id, ...launcher, toolCallTimeoutMs: 43200000 } }] }
      const file = join(env.DSH_HOME || join(home, '.dsh'), 'cordis.patch.yml')
      if (read(file)?.trimStart().startsWith('[')) {
        const isClef = (item: typeof row) => item.insert?.some(i => i.id === id + '-mcp' && ours(i.config))
        edit(file, 'mcp', before => {
          const rows = JSON.parse(before ?? '[]')
          const index = rows.findIndex(isClef)
          const owned = index >= 0
          if (!owned && before?.includes(id + '-mcp')) return { owned, conflict: true, after: before }
          if (enabled ? isDeepStrictEqual(rows[index], row) : !owned) return { owned, after: before }
          if (enabled) rows[owned ? index : rows.length] = row
          else rows.splice(index, 1)
          return { owned, after: JSON.stringify(rows, null, 2) + '\n' }
        }, text => JSON.parse(text).find(isClef))
      } else block(file, '- ' + JSON.stringify(row), text => text.includes(id + '-mcp'))
    }
  }
  const revision = createHash('sha256').update(JSON.stringify([driver, enabled, changes, inputs])).digest('hex')
  return { changes, revision, edits, state, templates }
}

function write(edit: FileEdit, value: string | null) {
  if (value === null) return unlinkSync(edit.path)
  mkdirSync(dirname(edit.path), { recursive: true })
  const temp = edit.path + '.' + randomUUID() + '.tmp'
  writeFileSync(temp, value, { flag: 'wx', mode: edit.mode })
  renameSync(temp, edit.path)
}

export function integrations(options: Options) {
  const directory = join(options.directory, 'integration-transactions')
  function plan() {
    const targets: Updates['targets'] = []
    const edits: FileEdit[] = []
    const templates: unknown[] = []
    // Compare only the Clef entry in shared files. A familiar command path
    // alone cannot prove that the user hasn't customized its args or environment.
    let history: Map<string, string[]> | undefined
    function managed(path: string, text: string, extract?: EntryReader) {
      if (!extract && legacySkills.has(digest(text))) return true
      if (!history) {
        history = new Map()
        for (const name of existsSync(directory) ? readdirSync(directory) : []) {
          if (!/^[a-f0-9-]{36}$/i.test(name)) continue
          try {
            const saved: FileEdit[] = JSON.parse(readFileSync(join(directory, name), 'utf8'))
            for (const edit of saved) {
              if (!edit.after || !existsSync(edit.path)) continue
              const file = realpathSync(edit.path)
              const versions = history.get(file) ?? []
              versions.push(edit.after)
              history.set(file, versions)
            }
          } catch { /* An unreadable backup does not establish ownership. */ }
        }
      }
      const current = extract ? extract(text) : text
      return history.get(path)?.some(source => {
        try { return isDeepStrictEqual(current, extract ? extract(source) : source) }
        catch { return false }
      }) ?? false
    }
    for (const driver of Driver.options) {
      let next
      try { next = prepare(options,driver,true,managed) }
      catch {
        targets.push({driver, entries:[], skipped:['config']})
        continue
      }
      if (!next.state.mcp) continue
      const entries = next.edits.map(e=>e.entry)
      const skipped = next.changes.filter(c=>c.action==='conflict').map(c=>c.entry)
      if (entries.length || skipped.length) targets.push({driver,entries,skipped})
      if (!entries.length) continue
      edits.push(...next.edits)
      templates.push([driver,next.templates])
    }
    // Changes to unrelated settings invalidate a pending write but must not
    // nag someone who already deferred the same Clef templates.
    const fingerprint = digest(JSON.stringify(templates))
    const revision = digest(JSON.stringify([targets,edits]))
    return { preview: {kind:'integrationUpdates' as const,targets,revision,fingerprint}, edits }
  }
  function commit(edits: FileEdit[], changes: Change[]): Extract<AdminResult, { kind: 'applied' }> {
    const transactionId = edits.length ? randomUUID() : null
    if (transactionId) {
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      writeFileSync(join(directory, transactionId), JSON.stringify(edits), { mode: 0o600, flag: 'wx', flush: true })
      const written: FileEdit[] = []
      try {
        for (const edit of edits) {
          if (read(edit.path) !== edit.before) throw new IntegrationError('stale-preview')
          write(edit, edit.after)
          written.push(edit)
        }
      } catch (error) {
        for (const edit of written.reverse()) write(edit, edit.before)
        throw error
      }
    }
    return { kind: 'applied', changes, transactionId }
  }
  return {
    updates: () => plan().preview,
    update(revision:string) {
      const { preview, edits } = plan()
      if (preview.revision !== revision) throw new IntegrationError('stale-preview')
      if (new Set(edits.map(e=>e.path)).size !== edits.length) throw new IntegrationError('integration-changed')
      return commit(edits, edits.map(({path,entry})=>({path,entry,action:'add'})))
    },
    list: () => Driver.options.map(driver => {
      try { return prepare(options, driver, true).state }
      catch { return { driver, mcp: false, skill: false, statusLine: false, extension: false } }
    }),
    preview(driver: Driver, enabled: boolean) {
      const { changes, revision } = prepare(options, driver, enabled)
      return { kind: 'preview' as const, changes, revision }
    },
    apply(driver: Driver, enabled: boolean, revision: string) {
      const next = prepare(options, driver, enabled)
      if (next.revision !== revision) throw new IntegrationError('stale-preview')
      if (enabled && next.changes.some(c => c.entry === 'mcp' && c.action === 'conflict')) throw new IntegrationError('mcp-name-taken')
      return commit(next.edits, next.changes)
    },
    undo(transactionId: string) {
      const saved: FileEdit[] = JSON.parse(readFileSync(join(directory, transactionId), 'utf8'))
      const edits = saved.map(edit => ({ ...edit, before: edit.after, after: edit.before }))
      if (edits.some(e => read(e.path) !== e.before)) throw new IntegrationError('integration-changed')
      return commit(edits, edits.map(({ path, entry, after, before }) =>
        ({ path, entry, action: (after?.length ?? 0) > (before?.length ?? 0) ? 'add' : 'remove' })))
    },
  }
}
