import { shellTokens } from '../ports'

const order = ['command', 'read', 'search', 'edit', 'agent', 'background', 'delete', 'push', 'publish', 'stop'] as const
type Category = typeof order[number]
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

export function summarize(actions: Action[], english = false) {
  const done = actions.filter(a => a.status === 'success' || a.status === 'done' || a.status === 'completed' || a.status === 'failed')
  const groups = Map.groupBy(done, classify)
  return order.flatMap(category => {
    const items = groups.get(category)
    if (!items) return []
    const count = (list: Action[]) => category === 'read' || category === 'edit'
      ? new Set(list.flatMap(item => item.paths!)).size : list.length
    const failed = count(items.filter(item => item.status === 'failed'))
    const suffix = !failed ? '' : english ? ' (' + failed + ' failed)' : '（' + failed + (category === 'search' ? ' 次失败）' : ' 个失败）')
    return [{ category, text: label(category, count(items), english) + suffix }]
  })
}
