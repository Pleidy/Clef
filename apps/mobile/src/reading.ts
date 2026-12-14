import { marked, type Token, type Tokens } from 'marked'
import type { AgentViewEvent } from '@clef/contracts'

export type ReadingPosition = { anchor?:string, inset?:number, offset?: number, last?: string }

// File entries can arrive after other rows, or on the next page. Deduplicate
// only within a turn, so editing the same file again stays visible.
export function groupFiles(rows: Pick<AgentViewEvent, 'kind' | 'id' | 'path'>[]) {
  const groups = new Map<string, Set<string>>()
  const committed = new Set<string>()
  let turn = ''
  for (const row of rows) {
    if (row.kind === 'state') turn = row.id
    if (row.kind !== 'file') continue
    const match = /^(change|file)\/(.+)\/[^/]+$/.exec(row.id)
    const id = match?.[2] ?? turn
    if (match?.[1] === 'change') {
      if (!committed.has(id)) groups.delete(id)
      committed.add(id)
    } else if (committed.has(id)) continue
    if (!row.path) continue
    const group = groups.get(id) ?? new Set<string>()
    group.add(row.path)
    groups.set(id, group)
  }
  return groups
}

export function fileLabels(paths: Set<string>) {
  const parts = Array.from(paths, path => path.split(/[\\/]/))
  let common = 0
  while (parts.length > 1 && parts.every(p => p.length > common + 1 && p[common] === parts[0][common])) common++
  return Array.from(paths, (path, i) => {
    const p = parts[i]
    return { path, name: p.at(-1)!, directory: p.slice(parts.length === 1 ? -2 : common, -1).join('/') }
  })
}

export function duration(seconds: number) {
  const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds % 3600 / 60)
  return [hours && hours + ' 小时', minutes && minutes + ' 分', (!minutes && !hours || seconds % 60) && seconds % 60 + ' 秒']
    .filter(Boolean).join(' ')
}

export function parseMessage(text: string): Token[] {
  // Preserve the original text when the lexer encounters pathological nesting.
  try { return marked.lexer(text, { gfm: true }) }
  catch { return [{ type: 'text', raw: text, text }] }
}

export function tableWidths(table: Tokens.Table, available: number) {
  const desired = table.header.map((cell, i) => {
    const size = (text: string) => Array.from(text).reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 2 : 1), 0)
    const chars = table.rows.reduce((n, row) => Math.max(n, size(row[i].text)), size(cell.text))
    return Math.min(248, Math.max(72, chars * 7 + 26))
  })
  const total = desired.reduce((a, b) => a + b, 0)
  // Fit small tables without compressing prose columns into vertical text.
  const target = Math.max(available, desired.reduce((n, w) => n + Math.min(w, 144), 0))
  const adjustable = desired.reduce((n, w) => n + Math.max(0, w - 144), 0)
  return desired.map(w => total <= target ? w + (target - total) / desired.length :
    w - (total - target) * Math.max(0, w - 144) / adjustable)
}

// Stopping an in-flight turn emits a synthetic failed completion. Its
// delivery identifier is distinct from real replies containing "stopped".
export function stopReceipt(row: Pick<AgentViewEvent, 'id' | 'kind'> & { text?: string }) {
  return row.kind === 'error' && row.id.startsWith('stop/') &&
    (!row.text || ['stopped', 'archived'].includes(row.text.trim()))
}
