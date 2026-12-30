import { randomUUID } from 'node:crypto'
import { constants, open, realpath } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { z } from 'zod'
import type { AdminResult, ProviderAdminCommand } from '@clef/contracts'
import { projectPath } from '@clef/engine/src/files/project.ts'
import { archivedFiles, type LocalFile, type LocalFileRequest, type SessionRow } from '../ports'
import { brainFor, imageType, registerToolImage } from './attachment-preview'
import { localFile } from './routes'

const MB = 1024 * 1024
const raster: Record<string, string> = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', webp: 'webp', gif: 'gif' }
const mime: Record<string, string> = {
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
  svg: 'image/svg+xml', woff: 'font/woff', woff2: 'font/woff2', json: 'application/json',
}
type Access = { allowedRoot: string; checkIgnore: boolean; delivered?: string }
const previews = new Map<string, Access & { dir: string; createdAt: number }>()
export const unauthorized = '未授权访问此文件'

// Index the engine pages already read for the conversation, including replacement tails.
const deliveries = new Map<string, { at: number; path: string; cwd: string }[]>()
export function registerDeliveries(page: Extract<AdminResult, { kind: 'detail' }>, offset = 0, fromEnd = false) {
  const { nativeId, cwd } = page.session
  const start = fromEnd ? page.next ?? 0 : page.replaceFrom ?? offset
  const sent = deliveries.get(nativeId)?.filter(item => fromEnd && offset ? item.at >= offset :
    item.at < start && (!fromEnd || page.replaceFrom != null)) ?? []
  for (const [i, message] of page.messages.entries()) {
    for (const image of message.meta?.images ?? []) registerToolImage(nativeId,image)
    for (const [slot, tool] of (message.meta?.tools ?? []).entries()) {
      if (tool.name !== 'SendUserFile' || tool.status !== 'done') continue
      const files = message.deliveries?.find(d => d.slot === slot)?.files ?? (page.copyAt != null ? archivedFiles(tool.summary) : undefined)
      for (const path of files ?? []) {
        if (isAbsolute(path) || isAbsolute(cwd)) sent.push({ at: start + i, path: resolve(cwd, path), cwd })
      }
    }
  }
  if (sent.length) deliveries.set(nativeId, sent)
  else deliveries.delete(nativeId)
}

function within(root: string, path: string) {
  const key = relative(root, path)
  return key !== '..' && !key.startsWith('../') && !isAbsolute(key)
}

async function read(path: string, { allowedRoot, checkIgnore, delivered }: Access, mode: 'read' | 'stat' | 'preview') {
  if (delivered ? path !== delivered : !within(allowedRoot, path)) throw Error(unauthorized)
  if (/\/\.git(?:\/|$)/i.test(path)) throw Error(unauthorized)
  const root = await realpath(allowedRoot)
  const file = join(root, relative(allowedRoot, path))
  if (/\/\.git(?:\/|$)/i.test(root)) throw Error(unauthorized)
  if (mode === 'preview' && root !== allowedRoot) throw Error(unauthorized)
  if (!checkIgnore && !delivered && root !== join(await realpath(dirname(allowedRoot)), basename(allowedRoot))) throw Error(unauthorized)
  // O_NOFOLLOW checks the leaf, including a dangling symlink.
  const target = delivered ? dirname(file) : file
  if (await realpath(target) !== target) throw Error(unauthorized)
  if (checkIgnore && !delivered) await projectPath(root, file)
  await using handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  const stat = await handle.stat()
  if (!stat.isFile() || stat.nlink !== 1) throw Error(unauthorized)
  if (checkIgnore && delivered) {
    try { await projectPath(root, file) }
    catch (error) {
      if (!(error instanceof Error && error.message === 'ignored-path') || within(join(root, '.clef/worktrees'), file)) throw error
      checkIgnore = false
    }
  }
  const extension = extname(file).slice(1).toLowerCase()
  const limit = Object.hasOwn(raster, extension) ? 24 : ['html', 'htm', 'svg'].includes(extension) ? 4 : mode === 'preview' ? 24 : 2
  const data = mode !== 'stat' && stat.size <= limit * MB ? await handle.readFile() : undefined
  return { path: file, name: basename(file), size: stat.size, extension, data,
    scope: { allowedRoot: root, checkIgnore, delivered: delivered && !checkIgnore ? file : undefined } }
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
    const sent = externalId && deliveries.get(externalId)?.find(item => item.path === path)
    const allowedRoot = roots.filter(root => isAbsolute(root) && within(root, path)).sort((a, b) => b.length - a.length)[0]
      ?? (sent && isAbsolute(sent.cwd) && within(sent.cwd, path) ? sent.cwd : undefined)
    if (allowedRoot) return { allowedRoot, checkIgnore: true, delivered: sent ? path : undefined }
    if (sent) return { allowedRoot: /^\/(?:tmp|var)(?=\/)/.exec(path)?.[0] ?? '/', checkIgnore: false, delivered: path }
    if (externalId) {
      const results = await Promise.all((['codex', 'claude', 'agy', 'gemini'] as const).map(async driver => {
        const result = await query({ kind: 'detail', driver, nativeId: externalId, limit: 0 })
        if (result.kind === 'error' && result.code === 'unknown-native-session') return
        if (result.kind !== 'detail' || result.session.nativeId !== externalId || result.session.driver !== driver) throw Error(unauthorized)
        return {...result.session,originId:driver==='agy' ? result.priorIds?.[1] : undefined}
      }))
      const hits = results.filter(s => !!s)
      if (hits.length === 1) {
        const { driver, cwd } = hits[0]
        if (driver === 'agy' && z.guid().safeParse(externalId).success) {
          const id=hits[0].originId ?? externalId
          return { allowedRoot: join(brainFor(brainRoot,id), id), checkIgnore: false }
        }
        if ((driver === 'claude' || driver === 'codex' || driver === 'gemini') && cwd && isAbsolute(cwd)) return { allowedRoot: cwd, checkIgnore: true }
      }
    }
    throw Error(unauthorized)
  }
  async function inspect({ href, externalId }: LocalFileRequest, mode: 'read' | 'stat') {
    const path = localFile(href)
    if (!path) throw Error(unauthorized)
    const access = await authorize(path, externalId)
    try { return { path, result: await read(path, access, mode) } }
    catch (error) {
      if (access.delivered && (error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
  }
  return {
    confirm(session: string, workspace: string, checkout: string) { tasks.set(session, [workspace, checkout]) },
    async exists(request: LocalFileRequest) { return !!await inspect(request, 'stat') },
    async open(request: LocalFileRequest, show = false): Promise<LocalFile | void> {
      const entry = await inspect(request, show ? 'stat' : 'read')
      if (!entry) return { kind: 'missing' }
      const { extension, data, scope, ...file } = entry.result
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
        previews.set(token, { dir, ...scope, createdAt: Date.now() })
        return { ...file, kind: 'html', text, previewUrl: 'clef-preview://' + token + '/' + encodeURIComponent(file.name) }
      }
      if (extension === 'md' || extension === 'markdown') return { ...file, kind: 'markdown', text, dir: dirname(entry.path) }
      const match = /^#L(\d+)(?:-L\d+)?$/.exec(new URL(request.href).hash)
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
