import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dataVariable, mcpName } from '../resources'

export async function registerProjectMcp(project: string, driver: 'codex' | 'claude', node: string, entry: string, directory: string) {
  const file = driver === 'claude' ? join(project, '.mcp.json') : join(project, '.codex', 'config.toml')
  const text = await readFile(file, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error
    return ''
  })
  const config = { command: node, args: [entry], env: { [dataVariable]: directory } }
  if (driver === 'claude') {
    const root = text ? JSON.parse(text) : {}
    root.mcpServers ??= {}
    if (mcpName in root.mcpServers) return false
    root.mcpServers[mcpName] = config
    await writeFile(file, JSON.stringify(root, null, 2) + '\n', { mode: 0o600 })
  } else {
    const section = 'mcp_servers.' + mcpName
    if (text.split('\n').some(line => line.replace(/["'\s]/g, '').startsWith('[' + section + ']'))) return false
    await mkdir(join(project, '.codex'), { recursive: true })
    await writeFile(file, text + '\n[' + section + ']\ncommand = ' + JSON.stringify(node) +
      '\nargs = ' + JSON.stringify(config.args) + '\n[' + section + '.env]\n' + dataVariable + ' = ' +
      JSON.stringify(directory) + '\n', { mode: 0o600 })
  }
  return true
}
