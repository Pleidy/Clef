import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dataVariable, mcpName } from '../resources'

export async function registerProjectMcp(project: string, driver: 'codex' | 'claude', node: string, entry: string, directory: string) {
  const file = driver === 'claude' ? join(project, '.mcp.json') : join(project, '.codex', 'config.toml')
  const text = await readFile(file, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error
    return ''
  })
  const config = { command: node, args: [entry], env: { [dataVariable]: directory, CLEF_CALLER: driver } }
  if (driver === 'claude') {
    const root = text ? JSON.parse(text) : {}
    root.mcpServers ??= {}
    if (mcpName in root.mcpServers) return false
    root.mcpServers[mcpName] = config
    await writeFile(file, JSON.stringify(root, null, 2) + '\n', { mode: 0o600 })
  } else {
    const section = 'mcp_servers.' + mcpName
    if (text.split('\n').some(line => /^\[mcp_servers\.clef(?:\.|\])/.test(line.replace(/["'\s]/g, '')))) return false
    await mkdir(join(project, '.codex'), { recursive: true })
    await writeFile(file, text + '\n[' + section + ']\ncommand = ' + JSON.stringify(node) +
      '\nargs = ' + JSON.stringify(config.args) + '\ntool_timeout_sec = 43200\n[' + section + '.env]\n' + dataVariable + ' = ' +
      JSON.stringify(directory) + '\nCLEF_CALLER = "codex"\n', { mode: 0o600 })
  }
  return true
}
