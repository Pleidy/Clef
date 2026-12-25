import { lstat, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'

// Only inspect projects from the engine catalog. No renderer-supplied paths,
// Git processes or repository configuration are needed to find the checkout.
async function repository(project: string) {
  let folder = await realpath(project)
  while (folder !== dirname(folder)) {
    const marker = join(folder, '.git')
    const meta = await lstat(marker).catch(() => undefined)
    if (meta?.isDirectory()) return folder
    if (meta?.isFile() && meta.size < 8192) {
      const pointer = /^gitdir: (.+)$/m.exec(await readFile(marker, 'utf8'))?.[1]
      if (!pointer) return
      const parent = dirname(resolve(folder, pointer))
      // A linked worktree points at <checkout>/.git/worktrees/<id>.
      if (basename(parent) === 'worktrees' && basename(dirname(parent)) === '.git') return dirname(dirname(parent))
      return folder
    }
    folder = dirname(folder)
  }
}


export function repositoryLookup(refresh: () => void) {
  const cache = new Map<string, { expires: number; repoId?: string; repoName?: string; repositoryKnown?: boolean }>()
  return (path: string) => {
    let value = cache.get(path)
    if (!value || value.expires < Date.now()) {
      const next = { expires: Date.now() + 300000, repositoryKnown: false }
      cache.set(path, next)
      void repository(path).then(root => {
        cache.set(path, { ...next, repositoryKnown: true, ...(root && {
          repoName: basename(root), repoId: createHash('sha256').update(root).digest('base64url'),
        }) })
        refresh()
      }).catch(() => {})
      value = next
    }
    const { repoId, repoName, repositoryKnown } = value
    return { repoId, repoName, repositoryKnown }
  }
}
