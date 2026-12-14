import { lstat, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import type { ProjectList } from '@clef/contracts'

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

export async function projectRepositories(projects: ProjectList) {
  const entries: [string, string][] = []
  const queue = projects.values()
  async function worker() {
    for (const { projectId } of queue) {
      const root = await repository(projectId).catch(() => undefined)
      if (root) entries.push([projectId, root])
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, projects.length) }, worker))
  return entries
}
