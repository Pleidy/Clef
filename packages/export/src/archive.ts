import { execFile } from 'node:child_process'
import { chmod, link, mkdir, mkdtempDisposable, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)

// Publish only a complete file, without replacing a file already at the chosen path.
export async function save(path: string, zip: boolean, build: (directory: string) => Promise<string | void>) {
  if (!isAbsolute(path)) throw new Error('invalid-destination')
  await using scratch = await mkdtempDisposable(join(dirname(path), '.export-'))
  const directory = join(scratch.path, 'contents')
  await mkdir(directory)
  const output = join(scratch.path, zip ? 'archive.zip' : 'document')
  const text = await build(directory)
  if (zip) {
    await execute('/usr/bin/zip', ['-q', '-X', '-r', output, '.'], { cwd: directory, env: { PATH: '/usr/bin:/bin' } })
    await chmod(output, 0o600)
  } else await writeFile(output, text!, { mode: 0o600 })
  await link(output, path)
  return path
}
