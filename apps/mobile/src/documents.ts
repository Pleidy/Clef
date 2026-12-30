import { DOMParser, type Element } from '@xmldom/xmldom'
import { strFromU8, unzipSync } from 'fflate'
import type { PhoneActivity } from '@clef/contracts'

type Asset = PhoneActivity['assets'][number]
export const isVideo = (name:string) => /\.(mov|mp4|m4v|webm|avi|mkv)$/i.test(name)

export function distinctFiles(entries: { asset: Asset, index: number }[]) {
  const seen = new Set<string>()
  return entries.filter(({ asset }) => {
    const key = JSON.stringify([asset.name, asset.size, asset.input, asset.revision || asset.id])
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function fileType(name: string) { return name.split('.').at(-1)?.toLowerCase() ?? '' }
export const canRead = (name: string) => ['md', 'markdown', 'txt', 'csv', 'xlsx', 'docx'].includes(fileType(name))
export const sizeLabel = (bytes: number) => bytes < 1048576 ? Math.ceil(bytes / 1024) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB'

export type Grid = { rows: string[][], clipped: boolean }
export type Sheet = { name: string, read(): Grid }
export type Paragraph = { text: string, level: number } | { table: string[][] }
export type DocumentContent = { kind: 'word', blocks: Paragraph[] } | { kind: 'book', sheets: Sheet[] }
  | { kind: 'md' | 'txt', text: string }

const maxRows = 300, maxCols = 32
const unsupported = () => new Error('此文件请使用系统预览')
export function columnName(index: number): string {
  return (index >= 26 ? columnName(Math.floor(index / 26) - 1) : '') + String.fromCharCode(65 + index % 26)
}

export function csv(text: string): Grid {
  const rows: string[][] = []
  let row: string[] = [], value = '', quoted = false, clipped = false
  const field = () => {
    if (row.length < maxCols) row.push(value)
    else clipped = true
    value = ''
  }
  for (let i = 0; i < text.length; i++) {
    if (rows.length >= maxRows) { clipped = true; break }
    const c = text[i]
    if (c === '"' && quoted && text[i + 1] === '"') { value += '"'; i++ }
    else if (c === '"' && (quoted || !value)) quoted = !quoted
    else if (quoted) value += c
    else if (c === ',') field()
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      field()
      rows.push(row)
      row = []
    } else value += c
  }
  if (row.length || value) { field(); rows.push(row) }
  return { rows, clipped }
}

// Read only the needed XML parts in memory. Never extract to paths, follow
// external relationships, execute macros or evaluate formulas.
function archive(data: Uint8Array, word: boolean) {
  let budget = 6 * 1024 * 1024
  const selected = word ? /^word\/document\.xml$/ :
    /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|styles\.xml|sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/
  const parts = unzipSync(data, { filter: file => {
    if (!selected.test(file.name)) return false
    budget -= Math.max(file.originalSize, file.size)
    if (budget < 0 || file.originalSize > 2500000) throw unsupported()
    return true
  } })
  return (name: string) => {
    if (!Object.hasOwn(parts, name)) return
    const text = strFromU8(parts[name])
    if (/<!DOCTYPE|<!ENTITY/i.test(text) || text.split('<', 45001).length > 45000) throw unsupported()
    const doc = new DOMParser({ onError: () => { throw unsupported() } }).parseFromString(text, 'application/xml')
    return doc.documentElement ?? undefined
  }
}
function all(root: Element | undefined, tag: string) {
  return root ? Array.from(root.getElementsByTagNameNS('*', tag)) : []
}
function attr(e: Element | undefined, key: string) {
  return e?.getAttribute('w:' + key) ?? e?.getAttribute(key) ?? ''
}
function richText(node: Element) {
  return all(node, 't').map(t => t.textContent).join('')
}

function wordDocument(body: Element): DocumentContent {
  const blocks: Paragraph[] = []
  for (const node of Array.from(body.children)) {
    if (node.localName === 'p') {
      const style = attr(all(node, 'pStyle')[0], 'val')
      const level = /^(title|标题)$/i.test(style) ? 1 : Number(/^(?:heading|标题)\s*([1-6])$/i.exec(style)?.[1] ?? 0)
      const text = all(node, '*').map(t => t.localName === 't' ? t.textContent :
        t.localName === 'tab' ? '\t' : t.localName === 'br' ? '\n' : '').join('')
      if (text.trim()) blocks.push({ text: (all(node, 'numPr').length ? '• ' : '') + text, level })
    } else if (node.localName === 'tbl') {
      const table = all(node, 'tr').map(tr => all(tr, 'tc').map(cell => all(cell, 'p').map(richText).join('\n')))
      if (table.length) blocks.push({ table })
    }
  }
  if (!blocks.length) throw unsupported()
  return { kind: 'word', blocks }
}

function numberText(raw: string, format: number, epoch1904: boolean) {
  const n = Number(raw)
  if (!raw || !Number.isFinite(n)) return raw
  if (format === 9 || format === 10) return (n * 100).toFixed(format === 9 ? 0 : 2) + '%'
  if (format >= 14 && format <= 22 && n >= 0 && n < 2958466) {
    const base = epoch1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, n < 60 ? 31 : 30)
    const date = new Date(base + Math.round(n * 86400000)).toISOString()
    if (format >= 18 && format <= 21) return date.slice(11, 19)
    return format === 22 ? date.slice(0, 16).replace('T', ' ') : date.slice(0, 10)
  }
  return raw
}

function workbook(xml: ReturnType<typeof archive>): DocumentContent {
  const book = xml('xl/workbook.xml')
  const relations = all(xml('xl/_rels/workbook.xml.rels'), 'Relationship')
  const strings = all(xml('xl/sharedStrings.xml'), 'si').map(richText)
  const formats = all(all(xml('xl/styles.xml'), 'cellXfs')[0], 'xf').map(e => Number(attr(e, 'numFmtId')))
  const epoch = ['true', '1'].includes(attr(all(book, 'workbookPr')[0], 'date1904'))
  const sheets: Sheet[] = []
  for (const sheet of all(book, 'sheet')) {
    if (['hidden', 'veryHidden'].includes(attr(sheet, 'state'))) continue
    const relation = relations.find(r => attr(r, 'Id') === attr(sheet, 'r:id'))
    if (!relation || attr(relation, 'TargetMode') === 'External') continue
    const target = attr(relation, 'Target').replace(/^\/?xl\//, '').replace(/^\.\//, '')
    if (!/^worksheets\/sheet\d+\.xml$/.test(target)) continue
    sheets.push({ name: attr(sheet, 'name'), read() {
      const data = xml('xl/' + target)
      if (!data) throw unsupported()
      const rows: string[][] = []
      let clipped = false
      for (const row of all(data, 'row')) {
        const r = Number(attr(row, 'r') || rows.length + 1) - 1
        if (!Number.isInteger(r) || r < 0 || r >= maxRows) { clipped = true; continue }
        while (rows.length <= r) rows.push([])
        for (const cell of all(row, 'c')) {
          const ref = /^[A-Z]+/.exec(attr(cell, 'r'))?.[0]
          const c = ref ? Array.from(ref).reduce((v, ch) => v * 26 + ch.charCodeAt(0) - 64, 0) - 1 : rows[r].length
          if (c >= maxCols) { clipped = true; continue }
          const type = attr(cell, 't')
          const raw = all(cell, 'v')[0]?.textContent ?? ''
          const formula = all(cell, 'f')[0]?.textContent
          rows[r][c] = type === 'inlineStr' ? richText(cell) :
            !raw && formula ? '=' + formula : type === 's' ? strings[Number(raw)] ?? '' :
            type === 'b' ? raw === '1' ? 'TRUE' : 'FALSE' : type && type !== 'n' ? raw :
            numberText(raw, formats[Number(attr(cell, 's'))], epoch)
        }
      }
      return { rows, clipped }
    } })
  }
  if (!sheets.length) throw unsupported()
  return { kind: 'book', sheets }
}

export const previewLimit = 8 * 1024 * 1024
export function readDocument(name: string, bytes: Uint8Array): DocumentContent {
  if (bytes.length > previewLimit) throw unsupported()
  const ext = fileType(name)
  if (ext === 'xlsx') return workbook(archive(bytes, false))
  if (ext === 'docx') {
    const body = all(archive(bytes, true)('word/document.xml'), 'body')[0]
    if (!body) throw unsupported()
    return wordDocument(body)
  }
  if (bytes.length > 512 * 1024) throw unsupported()
  const text = strFromU8(bytes).replace(/^\uFEFF/, '')
  if (ext === 'csv') return { kind: 'book', sheets: [{ name: 'CSV', read: () => csv(text) }] }
  return { kind: ext === 'txt' ? 'txt' : 'md', text }
}
