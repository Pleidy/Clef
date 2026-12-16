import { randomUUID } from 'node:crypto'
import { constants, open, realpath } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { z } from 'zod'
import type { AdminResult, ProviderAdminCommand } from '@clef/contracts'
import { projectPath } from '@clef/engine/src/files/project.ts'
import type { LocalFile, LocalFileRequest, SessionRow } from '../ports'
import { imageType } from './attachment-preview'
import { localFile } from './routes'

const MB = 1024 * 1024
const raster: Record<string, string> = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', webp: 'webp', gif: 'gif' }
const mime: Record<string, string> = {
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
  svg: 'image/svg+xml', woff: 'font/woff', woff2: 'font/woff2', json: 'application/json',
}
type Access = { allowedRoot: string; checkIgnore: boolean }
const previews = new Map<string, Access & { dir: string; createdAt: number }>()
export const unauthorized = '未授权访问此文件'

function within(root: string, path: string) {
  const key = relative(root, path)
  return key !== '..' && !key.startsWith('../') && !isAbsolute(key)
}

async function read(path: string, { allowedRoot, checkIgnore }: Access, mode: 'read' | 'reveal' | 'preview') {
  if (!within(allowedRoot, path)) throw Error(unauthorized)
  const root = await realpath(allowedRoot)
  const file = join(root, relative(allowedRoot, path))
  if (mode === 'preview' && root !== allowedRoot) throw Error(unauthorized)
  if (!checkIgnore && root !== join(await realpath(dirname(allowedRoot)), basename(allowedRoot))) throw Error(unauthorized)
  if (await realpath(file) !== file) throw Error(unauthorized)
  if (checkIgnore) await projectPath(root, file)
  await using handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  const stat = await handle.stat()
  if (!stat.isFile() || stat.nlink !== 1) throw Error(unauthorized)
  const extension = extname(file).slice(1).toLowerCase()
  const limit = Object.hasOwn(raster, extension) ? 24 : ['html', 'htm', 'svg'].includes(extension) ? 4 : mode === 'preview' ? 24 : 2
  const data = mode !== 'reveal' && stat.size <= limit * MB ? await handle.readFile() : undefined
  return { path: file, name: basename(file), size: stat.size, extension, data, root }
}

export function localFiles(directory: string, brainRoot: string, summaries: Map<string, SessionRow>,
  query: (command: ProviderAdminCommand) => Promise<AdminResult>, reveal: (path: string) => void) {
  const tasks = new Map<string, string[]>()
  async function authorize(path: string, externalId?: string): Promise<Access> {
    const roots = [join(directory, 'scratch'), join(directory, 'worktrees'), ...Array.from(tasks.values()).flat()]
    for (const row of summaries.values()) {
      roots.push(row.projectId)
      if (row.projectRoot) roots.push(row.projectRoot)
    }
    const allowedRoot = roots.filter(root => isAbsolute(root) && within(root, path)).sort((a, b) => b.length - a.length)[0]
    if (allowedRoot) return { allowedRoot, checkIgnore: true }
    if (externalId) {
      const results = await Promise.all((['codex', 'claude', 'agy', 'gemini'] as const).map(async driver => {
        const result = await query({ kind: 'detail', driver, nativeId: externalId, limit: 0 })
        if (result.kind === 'error' && result.code === 'unknown-native-session') return
        if (result.kind !== 'detail' || result.session.nativeId !== externalId || result.session.driver !== driver) throw Error(unauthorized)
        return result.session
      }))
      const hits = results.filter(s => !!s)
      if (hits.length === 1) {
        const { driver, cwd } = hits[0]
        if (driver === 'agy' && z.guid().safeParse(externalId).success) {
          return { allowedRoot: join(brainRoot, externalId), checkIgnore: false }
        }
        if ((driver === 'claude' || driver === 'codex' || driver === 'gemini') && cwd && isAbsolute(cwd)) return { allowedRoot: cwd, checkIgnore: true }
      }
    }
    throw Error(unauthorized)
  }
  return {
    confirm(session: string, workspace: string, checkout: string) { tasks.set(session, [workspace, checkout]) },
    async open({ href, externalId }: LocalFileRequest, show = false): Promise<LocalFile | void> {
      const path = localFile(href)
      if (!path) throw Error(unauthorized)
      const access = await authorize(path, externalId)
      const { extension, data, root, ...file } = await read(path, access, show ? 'reveal' : 'read')
      if (show) return reveal(file.path)
      const binary = { ...file, kind: 'binary' as const }
      if (!data) return binary
      if (Object.hasOwn(raster, extension) || extension === 'svg') {
        const type = extension === 'svg' ? 'svg+xml' : raster[extension]
        if (extension !== 'svg' && imageType(data) !== type) return binary
        return { ...file, kind: 'image', src: 'data:image/' + type + ';base64,' + data.toString('base64') }
      }
      if (data.includes(0)) return binary
      const text = data.toString('utf8')
      const dir = dirname(file.path)
      if (extension === 'html' || extension === 'htm') {
        const token = randomUUID()
        if (previews.size >= 32) previews.delete(previews.keys().next().value!)
        previews.set(token, { dir, allowedRoot: root, checkIgnore: access.checkIgnore, createdAt: Date.now() })
        return { ...file, kind: 'html', text, previewUrl: 'clef-preview://' + token + '/' + encodeURIComponent(file.name) }
      }
      if (extension === 'md' || extension === 'markdown') return { ...file, kind: 'markdown', text, dir: dirname(path) }
      const match = /^#L(\d+)(?:-L\d+)?$/.exec(new URL(href).hash)
      return { ...file, kind: 'text', text, extension, line: match ? Number(match[1]) : undefined }
    },
  }
}

export async function previewResponse(request: Request) {
  try {
    const url = new URL(request.url)
    const access = previews.get(url.host)
    if (!access) return new Response(null, { status: 403 })
    const path = resolve(access.dir, decodeURIComponent(url.pathname.slice(1)))
    if (!within(access.dir, path)) throw Error(unauthorized)
    const { data, extension } = await read(path, access, 'preview')
    if (!data) throw Error(unauthorized)
    const type = Object.hasOwn(raster, extension) ? 'image/' + raster[extension] : mime[extension] ?? 'application/octet-stream'
    return new Response(data, { headers: {
      'Content-Type': type === 'text/html' ? 'text/html; charset=utf-8' : type,
      'Content-Security-Policy': "default-src clef-preview: data: blob: 'unsafe-inline'; connect-src 'none'; object-src 'none'; base-uri 'self'",
    } })
  } catch { return new Response(null, { status: 403 }) }
}
