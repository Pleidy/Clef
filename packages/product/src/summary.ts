import { tokens as shellTokens } from './checks.ts'
import { editTarget } from './tools.ts'

export const claudeUpdatePrefix = 'claude-update/'

const order = ['command', 'read', 'search', 'edit', 'agent', 'background', 'delete', 'push', 'publish', 'stop'] as const
export type Category = typeof order[number]
type Action = { category?: string; paths?: string[]; command?: string; status?: string }
export function isImpact(category: string) {
  return category === 'delete' || category === 'push' || category === 'publish' || category === 'stop'
}

function temporary(path: string, variables: Set<string>): boolean {
  if (/(^|\/)\.\.(\/|$)/.test(path)) return false
  if (/^\/(?:tmp|private\/tmp|var\/folders)\//.test(path)) return true
  const variable = /^\$(?:\{(\w+)\}|(\w+))(?:\/|$)/.exec(path)
  return !!variable && variables.has(variable[1] ?? variable[2])
}

function program(args: string[], nested: boolean, variables:Set<string>): Category | undefined {
  for (const arg of args) {
    if (arg==='export' || arg==='local') continue
    const match = /^(\w+)=(.*)$/.exec(arg)
    if (!match) break
    const [,key,value] = match
    const mktemp = /^\$\(mktemp(?:\s+-[a-zA-Z]+)*(?:\s+(.+))?\)$/.exec(value)
    const temp = mktemp ? !mktemp[1] || / -t /.test(value) || temporary(mktemp[1].replace(/^["']|["']$/g,''),variables)
      : temporary(value,variables)
    if (temp) variables.add(key)
    else variables.delete(key)
  }
  let i = 0
  while (/^(?:\w+=|(?:\S*\/)?(?:env|sudo|time|command)$)/.test(args[i])) i++
  const name = args[i++]?.split('/').at(-1)
  if (!name) return
  if (!nested && name === 'ssh') {
    while (args[i]?.startsWith('-')) {
      const option = args[i++]
      if (option === '--') break
      if (/^-[BbcDEeFIiJLlmOopQRSWw]$/.test(option)) i++
    }
    return impact(args.slice(i + 1).join(' '), true)
  }
  if (!nested && /^(ba|z)?sh$/.test(name) && /^-l?c$/.test(args[i])) return impact(args[i + 1] ?? '', true)
  if (args.includes('--dry-run') || args.includes('--help')) return
  if (name === 'git') {
    while (args[i]?.startsWith('-')) i += /^(-C|-c|--git-dir|--work-tree)$/.test(args[i]) ? 2 : 1
    const verb = args[i]
    if (args.slice(i + 1).some(a => /^-[^-]*n/.test(a))) return
    if (verb === 'push') return 'push'
    if (verb === 'rm' || verb === 'clean' || verb === 'branch' && args.some(a => /^(-[dD]|--delete)$/.test(a))) return 'delete'
  }
  if (/^(rm|rmdir|unlink)$/.test(name) || name === 'find' && args.includes('-delete')) {
    const end = args.indexOf('--',i)
    const targets = name==='find' ? args.slice(i,args.findIndex((a,j)=>j>=i && a.startsWith('-'))) :
      args.slice(i).filter((a,j)=>end>=0 && i+j>end || !a.startsWith('-'))
    if (!targets.length || !targets.every(path=>temporary(path,variables))) return 'delete'
  }
  if (/^(kill|killall|pkill)$/.test(name) && args[i] !== '-0' || name === 'systemctl' && args[i] === 'stop') return 'stop'
  if (name === 'docker') {
    if (args[i] === 'push') return 'push'
    if (args[i] === 'rm') return 'delete'
    if (args[i] === 'stop' || args[i] === 'kill') return 'stop'
  }
  if (/^(npm|pnpm|yarn|bun|cargo|dotnet|deno|uv)$/.test(name) && args[i] === 'publish') return 'publish'
}

// Inspect each command position, never argument text or redirected input.
function impact(command: string, nested = false): Category | undefined {
  const tokens = shellTokens(command)
  const variables = new Set(['TMPDIR'])
  let args: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    const { word, op } = tokens[i]
    if (!op) args.push(word)
    else if (op.includes('>&')) continue
    else if (op.startsWith('<') || op.endsWith('>')) i++
    else {
      const category = program(args, nested, variables)
      if (category) return category
      args = []
    }
  }
  return program(args, nested, variables)
}

export function classify(action: Action): Category | undefined {
  const { category, paths, command, status } = action
  if (category === 'image' || category === 'internal' || category === 'plan' || category === 'planText' || category === 'thinking') return
  const effect = command && impact(command)
  if (effect) return status === 'failed' ? 'command' : effect
  if (category === 'read' || category === 'edit') return paths?.length ? category : 'command'
  if (category === 'search' || category === 'agent' || category === 'background') return category
  return 'command'
}

function label(category: Category, n: number, en: boolean) {
  const plural = n === 1 ? '' : 's'
  const times = n === 1 ? 'once' : n + ' times'
  switch (category) {
    case 'command': return en ? 'Ran ' + n + ' command' + plural : '已运行 ' + n + ' 个命令'
    case 'read': return en ? 'Read ' + n + ' file' + plural : '已读取 ' + n + ' 个文件'
    case 'search': return en ? 'Searched ' + times : '已搜索 ' + n + ' 次'
    case 'edit': return en ? 'Edited ' + n + ' file' + plural : '已编辑 ' + n + ' 个文件'
    case 'agent': return en ? 'Started ' + n + ' subagent' + plural : '已启动 ' + n + ' 个子代理'
    case 'background': return en ? 'Completed ' + n + ' background command' + plural : '已完成 ' + n + ' 个后台命令'
    case 'delete': return en ? 'Deleted ' + n + ' item' + plural : '已删除 ' + n + ' 项'
    case 'push': return en ? 'Pushed ' + times : '已推送 ' + n + ' 次'
    case 'publish': return en ? 'Published ' + times : '已发布 ' + n + ' 次'
    case 'stop': return en ? 'Stopped ' + n + ' item' + plural : '已停止 ' + n + ' 项'
  }
}

export type ProcessCount = { category: Category; count: number; failed: number }

export function tally(actions: Action[]): ProcessCount[] {
  const groups = new Map<Category, Action[]>()
  for (const action of actions) {
    if (!['success','done','completed','failed'].includes(action.status ?? '')) continue
    const key = classify(action)
    if (!key) continue
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(action)
  }
  return order.flatMap(category => {
    const items = groups.get(category)
    if (!items) return []
    const count = (list: Action[]) => category === 'read' || category === 'edit'
      ? new Set(list.flatMap(item => item.paths!)).size : list.length
    return [{ category, count: count(items), failed: count(items.filter(item => item.status === 'failed')) }]
  })
}

export function formatCounts(counts: ProcessCount[], english = false, showFailures = true) {
  return counts.map(({ category, count, failed }) => {
    const suffix = !showFailures || !failed ? '' : english ? ' (' + failed + ' failed)' : '（' + failed + (category === 'search' ? ' 次失败）' : ' 个失败）')
    return { category, text: label(category, count, english) + suffix }
  })
}

export function summarize(actions: Action[], english = false, showFailures = true) {
  return formatCounts(tally(actions), english, showFailures)
}

type Omission = { order: readonly (Category | 'failed')[]; ellipsis: boolean }
export const mobileOmission: Omission = {
  order: ['failed','read','search','background','command','edit','agent'], ellipsis: false
}

export function fitSummary(items: { category: string; text: string }[], options: Omission, fits: (text: string) => boolean, english = false) {
  const join = () => items.map(item => item.text).join(english ? ', ' : '，')
  let text = join()
  for (const key of options.order) {
    if (fits(text)) break
    if (key === 'failed') {
      items = items.map(item => ({ ...item, text: item.text.replace(/（\d+ [个次]失败）$| \(\d+ failed\)$/, '') }))
    } else {
      if (items.length === 1 || isImpact(key) || !items.some(item => item.category === key)) continue
      items = items.filter(item => item.category !== key)
    }
    text = join() + (options.ellipsis ? '…' : '')
  }
  return text
}

export function isOperation(category?: string) {
  return category !== 'thinking' && category !== 'plan' && category !== 'internal' && category !== 'planText'
}

type Part = { body: unknown; text?: string; progress?: boolean } | Action
export function resultStart(parts: Part[]) {
  const last = parts.findLastIndex(p => 'body' in p ? p.progress : isOperation(p.category))
  return last < 0 ? -1 : last + 1
}

export function canFold(finalLength: number, longestEarlier: number) {
  return finalLength > 0 && (finalLength >= 60 || longestEarlier < 200)
}

export function finalStart(parts: Part[]) {
  const start = resultStart(parts)
  if (start < 0) return -1
  let length = 0, earlier = 0
  for (const [i, p] of parts.entries()) {
    if (!('body' in p) || !p.text) continue
    if (i < start) earlier = Math.max(earlier, p.text.trim().length)
    else length += p.text.trim().length
  }
  return canFold(length, earlier) ? start : -1
}

type Translate = (zh: string, en: string) => string

export function elapsed(ms: number, t: Translate = zh => zh) {
  const s = Math.floor(ms / 1000)
  return (s >= 60 ? Math.floor(s / 60) + t(' 分 ', 'm ') : '') + s % 60 + t(' 秒', 's')
}

export function checklistRange(length:number, current:number) {
  if (length<=8) return [0,length]
  const start=Math.max(0,Math.min(current-2,length-5))
  return [start,start+5]
}

export function operationLabel(action: Action & { name: string }, t: Translate = zh => zh) {
  const file = action.paths?.length === 1 && action.paths[0].split('/').at(-1)
  switch (action.category === 'read' || action.category === 'edit' ? action.category : classify(action)) {
    case 'read': return file ? t('正在读取 ', 'Reading ') + file : t('正在读取文件','Reading files')
    case 'edit': return file ? t('正在编辑 ', 'Editing ') + file : t('正在编辑文件','Editing files')
    case 'search': return /web/i.test(action.name) ? t('正在搜索网页','Searching the web') : t('正在搜索','Searching')
    case 'agent': return t('正在等待子代理','Waiting for subagents')
    case 'delete': return t('正在删除','Deleting')
    case 'push': return t('正在推送','Pushing')
    case 'publish': return t('正在发布','Publishing')
    case 'stop': return t('正在停止','Stopping')
    default: return t('正在运行命令','Running command')
  }
}

export function description(a: Action & { name: string; value: string }, t: Translate = zh => zh) {
  if (a.category === 'thinking') return t('思考过程','Thinking') + ' · ' + a.value.slice(0,80)
  if (a.category === 'plan') return t('进度清单','Progress')
  const kind = classify(a)
  const label = kind === 'agent' ? t('子代理','Subagent') : kind === 'read' ? t('读取','Read') :
    kind === 'edit' ? t('编辑','Edit') : kind === 'search' ? t('搜索','Search') :
    kind === 'background' ? t('后台命令','Background command') :
    kind === 'delete' ? t('删除','Delete') : kind === 'push' ? t('推送','Push') :
    kind === 'publish' ? t('发布','Publish') : kind === 'stop' ? t('停止','Stop') :
    /^git (diff|status|log)\b/.test(a.command ?? '') ? t('查看 Git 记录','View Git history') :
    a.command?.startsWith('ssh ') ? t('远程命令','Remote command') : t('运行','Run')
  return label + ' · ' + (a.paths?.join(t('、',', ')) || a.value || a.command || a.name)
}

export function processHeading(ms?: number | null, t: Translate = zh => zh) {
  return ms != null ? t('已处理 ', 'Processed in ') + elapsed(ms, t) : t('处理过程', 'Activity')
}

export function agentWait(name:string, command='') {
  return /(?:^|__|[./])agent_wait$/i.test(name) || commandTool.test(name) && /\bclef\s+wait\b/.test(command)
}

export const commandTool = /^(Bash|exec_command|shell|shell_command|run_command|commandExecution)$/i

export function bookkeeping(name: string) {
  return name === 'mcp__ccd_turn__update_plan' || name === 'mcp__ccd_turn__wrap_up'
}

export function toolCategory(name: string) {
  return bookkeeping(name) || /^(ToolSearch|TodoWrite|update_plan|update_steps|write_todos|ExitPlanMode|EnterPlanMode|AskUserQuestion)$/i.test(name) ? 'internal'
    : /^(read|read_file|view_file|view_image)$/i.test(name) ? 'read'
    : /^(edit|write|multiedit|apply_patch|edit_file|write_file|write_to_file|replace_file_content|multi_replace_file_content)$/i.test(name) ? 'edit'
    : /^(grep|glob|search|search_web|websearch|webfetch|list_dir|list_directory|find_by_name|search_file_content|grep_search|file_search|ls|find)$/i.test(name) ? 'search'
    : /^(agent|task|spawn_agent|invoke_subagent)$/i.test(name) ? 'agent'
    : name === 'imageGeneration' ? 'image'
    : name === 'background_command' ? 'background' : undefined
}

type Input = Parameters<typeof editTarget>[2] & { pattern?: string; url?: string }
type CommandAction = { type: string; path?: string; query?: string }
export function operation(tool: string, input?: Input, kind?: string, locations?: string[], actions?: CommandAction[]): {
  category?: 'read' | 'search' | 'background' | 'internal'; paths?: string[]; query?: string
} {
  if (actions?.length) {
    if (actions.every(a => a.type === 'read' && a.path)) return { category: 'read', paths: actions.map(a => a.path!) }
    if (actions.every(a => a.type === 'search' || a.type === 'listFiles'))
      return { category: 'search', query: actions.map(a => a.query ?? a.path).filter(Boolean).join('、') }
    return {}
  }
  const category = toolCategory(tool)
  if (category === 'internal' || category === 'background') return { category }
  if (tool === 'Bash' && input?.run_in_background) return { category: 'background' }
  if (kind === 'search' || category === 'search')
    return { category: 'search', query: input?.query ?? input?.pattern ?? input?.url ?? input?.path }
  const { path, edit } = editTarget(kind, tool, input)
  if (edit && path) return { paths: [path] }
  if (kind === 'read' || category === 'read') {
    const paths = path ? [path] : locations
    if (paths?.length) return { category: 'read', paths }
  }
  return {}
}

export function recordedAction(tool: { name: string; summary: string; durationMs?: number; status: string }) {
  const {name,summary:value,status,durationMs:ms} = tool
  const category = toolCategory(name)
  return { name,value,status,ms,category,paths:category==='read'||category==='edit'?value.split('\n'):undefined,
    command: commandTool.test(name) || category==='background' ? value : undefined }
}

export function dispatchIds(action: Action & { name: string; output?: string }) {
  if (!action.output || action.status === 'failed' || !(/(?:^|__)agent_(?:start|review|run|batch)$/.test(action.name) ||
    /\bclef\s+(?:agent[_ -])?(?:start|run|review|batch)\b/.test(action.command ?? ''))) return []
  return Array.from(action.output.matchAll(/\bsession(?:_id|Id)?["']?\s*[:=]\s*["']?([\w.-]+)/g), m => m[1])
}
