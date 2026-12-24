import { shellBody } from './checks.ts'

export function actionKind(title: string, command?: string) {
  const body = shellBody(command ?? title).replace(/[ \t]+/g, ' ')
  const parts = body.split(/&&|\|\||[;\n|]/).map(s => s.trim().replace(/^(?:\w+=\S+\s+)*(?:\S*\/)?/, ''))
  if (body.includes('>|') || parts.some(s => /(?:^|\s)(?:--force(?:-with-lease)?|-f|--overwrite|-delete)(?:\s|$)/.test(s) ||
    /^(?:sudo|rm|rmdir|unlink|del|remove-item|docker push|(?:npm|pnpm|yarn|bun|cargo|dotnet|deno|uv) publish|gh (?:\S+ )?(?:create|merge|close))\b/.test(s) ||
    /^git\s+(?:(?:-C\s+\S+|--\S+)\s+)*(?:commit\b|push\b|rm\b|clean\b|rebase\b|reset\b.*--hard\b|branch\b.*\s(?:-[dD]|--delete)\b)/.test(s))) return 'separate'
  if (parts.every(s => /^(?:view_file|read_file|read|glob|grep|search_web|websearch|webfetch|rg|ls|cat|head|tail|find|pwd|wc|sed -n|git (?:status|diff|log|show))\b/i.test(s))) return 'read'
  return command ? 'command' : 'other'
}

export type ProcessAction = { name: string, value: string, status: string, command?: string, ms?: number, output?: string }
export function category(a: ProcessAction) {
  if (actionKind(a.name, a.command) === 'separate' || /^(delete_file|publish|commit|push)$/i.test(a.name)) return 'separate'
  const name = a.command ? shellBody(a.command) : a.name
  if (/^(rg|grep|glob|find|search_web|websearch|webfetch|search|grep_search|file_search)\b/i.test(name)) return 'search'
  if (/^(edit|multiedit|write|apply_patch|write_file|write_to_file|edit_file|replace_file_content|multi_replace_file_content|修改文件)($|\s)/i.test(name)) return 'edit'
  if (actionKind(a.name, a.command) === 'read') return 'read'
  return a.command ? 'command' : 'tool/' + a.name
}
export function groups<T extends ProcessAction>(items: T[], platform: 'desktop' | 'mobile' = 'desktop') {
  const rows: T[][] = []
  let prev = ''
  for (const item of items) {
    const key = category(item)
    const single = key==='separate' || platform==='mobile' && (key.startsWith('tool/') || item.status==='failed')
    if (single || key !== prev) rows.push([])
    rows.at(-1)!.push(item)
    prev = single ? '' : key
  }
  return rows
}
export function describe(items: ProcessAction[], t: (zh:string,en:string)=>string = zh=>zh) {
  const current = items.findLast(a => a.status === 'running')
  const first = current ?? items[0], kind = category(first)
  if (first.name==='script') return {kind,label:current?t('正在运行脚本','Running script'):t('运行脚本','Run script'),
    examples:'',repeat:items.length>1?items.length:0}
  const values = [...new Set((current ? [current] : items).map(a => (a.command || a.value).split('\n')[0]))]
  const n = values.length, count = items.length
  const files = kind === 'read' || kind === 'edit'
  const examples = values.slice(0, 4).map(v => files ? v.split('/').at(-1) : v).join(t('、', ', ')) + (n > 4 ? '…' : '')
  const name = first.name.replace(/^mcp__([^_].*?)__/, '$1 · ')
  const label = current ? (
    kind === 'read' ? t('正在查看', 'Reading') :
    kind === 'edit' ? t('正在修改', 'Editing') :
    kind === 'search' ? t('正在搜索', 'Searching') :
    first.command ? t('正在运行', 'Running') : t('正在使用 ', 'Using ') + name
  ) : kind === 'read' ? t('查看了 ' + n + ' 个文件', 'Read ' + n + (n === 1 ? ' file' : ' files')) :
    kind === 'edit' ? t('修改了 ' + n + ' 个文件', 'Edited ' + n + (n === 1 ? ' file' : ' files')) :
    kind === 'search' ? t('搜索了 ' + count + ' 次', 'Searched ' + count + (count === 1 ? ' time' : ' times')) :
    first.command ? n === 1 ? t('运行了', 'Ran') : t('运行了 ' + count + ' 条命令', 'Ran ' + count + ' commands') :
    first.name.startsWith('mcp__') ? t('使用了 ', 'Used ') + name : name
  return { kind, label, examples: examples === first.name && !first.command ? '' : examples,
    repeat: count > 1 && (n === 1 || kind.startsWith('tool/')) ? count : 0 }
}

