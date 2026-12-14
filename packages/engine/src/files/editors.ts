import { execFile } from 'node:child_process'
import { access, constants, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import type { FileAction } from '@clef/contracts'

type Open = Extract<FileAction, { kind: 'editor.open' }>
type Editor = { id: Open['editor']; name: string; app?: string; command?: string; cli?: string }

const editors: Editor[] = [
  { id: 'vscode', name: 'VS Code', app: 'Visual Studio Code', command: 'code', cli: 'Resources/app/bin/code' },
  { id: 'cursor', name: 'Cursor', cli: 'Resources/app/bin/cursor' },
  { id: 'zed', name: 'Zed', cli: 'MacOS/cli' },
  { id: 'xcode', name: 'Xcode', command: 'xed', cli: 'Developer/usr/bin/xed' },
  { id: 'idea', name: 'IntelliJ IDEA' }, { id: 'webstorm', name: 'WebStorm' },
  { id: 'pycharm', name: 'PyCharm' }, { id: 'goland', name: 'GoLand' },
  { id: 'clion', name: 'CLion' }, { id: 'rider', name: 'Rider' }, { id: 'rustrover', name: 'RustRover' },
]

async function find(editor: Editor) {
  const command = editor.command ?? editor.id
  const paths = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)
    .map(dir => join(dir, command))
  for (const root of ['/Applications', join(homedir(), 'Applications')]) {
    paths.push(join(root, (editor.app ?? editor.name) + '.app', 'Contents', editor.cli ?? 'MacOS/' + command))
  }
  for (const file of paths) {
    // The system xed shim can prompt to install developer tools.
    if (file === '/usr/bin/xed') continue
    try {
      await access(file, constants.X_OK)
      if ((await stat(file)).isFile()) return file
    } catch { /* No executable at this location. */ }
  }
}

export async function installedEditors() {
  const paths = await Promise.all(editors.map(find))
  return editors.flatMap(({ id, name }, i) => paths[i] ? [{ id, name }] : [])
}

const run = promisify(execFile)

export async function openEditor(root: string, target: string, { editor, line, path }: Open) {
  const executable = await find(editors.find(item => item.id === editor)!)
  if (!executable) throw new Error('editor-unavailable')
  let args = [target]
  if (line && path) {
    const position = target + ':' + line
    if (editor === 'vscode' || editor === 'cursor') args = ['--goto', position]
    else if (editor === 'zed') args = [position]
    else args = ['--line', String(line), target]
  }
  await run(executable, args, { cwd: root })
}

export async function reveal(file: string) {
  await run('/usr/bin/open', ['-R', file])
}
