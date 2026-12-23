import type { Decision } from '@clef/contracts'

type Data = Record<string, unknown>
type Line = { label: string, value: string, code?: boolean }
const record = (v: unknown): Data => v && typeof v === 'object' ? v as Data : {}
function parse(text: string): unknown {
  try { return JSON.parse(text) } catch { return text }
}
function describe(v: unknown): string {
  if (Array.isArray(v)) return v.map(describe).join('、')
  if (v && typeof v === 'object') return Object.entries(v).map(([k, value]) => k + ' · ' + describe(value)).join('\n')
  return String(v ?? '')
}
function stats(data: Data) {
  const patch = String(data.diff ?? data.unified_diff ?? data.patch ?? '')
  const count = (mark: string) => patch.split('\n').filter(s => s.startsWith(mark) && !s.startsWith(mark.repeat(3))).length
  const before = data.old_string ?? data.oldString
  const after = data.new_string ?? data.newString ?? data.content
  const lines = (v: unknown) => v ? String(v).split('\n').length : 0
  if (!patch && before === undefined && after === undefined && data.additions == null) return '未提供差异统计'
  return '+' + (data.additions ?? (patch ? count('+') : lines(after))) + '  −' + (data.deletions ?? (patch ? count('-') : lines(before)))
}
export function approval(text: string) {
  const raw = record(parse(text))
  const tool = String(raw.tool ?? '')
  const input = record(raw.input)
  const lines: Line[] = []
  function line(label: string, v: unknown, code = false) {
    const value = describe(v)
    if (value) lines.push({ label, value, code })
  }
  let title: string
  if (tool === 'ExitPlanMode') {
    title = '审阅方案'
    line('方案', input.plan || '未提供方案正文')
  } else if (['commandExecution', 'Bash', 'shell'].includes(tool)) {
    title = '运行命令'
    line('命令', input.command || '执行端未提供命令', true)
    line('工作目录', input.cwd || '会话工作目录', true)
    line('原因', input.reason || input.description || '执行端未说明')
  } else if (['fileChange', 'Write', 'Edit', 'MultiEdit', 'apply_patch'].includes(tool)) {
    title = '修改文件'
    const files = input.changes ?? input.files
    if (files) {
      for (const [name, value] of Object.entries(record(files))) {
        const file = record(value)
        line(typeof value === 'string' && Array.isArray(files) ? value : String(file.path ?? name), stats(file))
      }
    } else if (input.file_path || input.path) line(String(input.file_path ?? input.path), stats(input))
    else line('文件列表', '执行端未提供文件和差异明细')
    line('授权目录', input.grantRoot, true)
    line('原因', input.reason)
  } else if (tool) {
    title = tool === 'permissions' ? '授予权限' : '调用 MCP 工具'
    line('工具', input.tool_name ?? tool, true)
    const args = record(input.arguments ?? input.tool_params ?? input)
    for (const [name, value] of Object.entries(args)) {
      const summary = describe(value)
      line(name, summary.length > 180 ? summary.slice(0, 180) + '…' : summary)
    }
    if (!Object.keys(args).length) line('参数', '无参数')
  } else {
    title = '操作审批'
    line('请求', typeof parse(text) === 'string' ? text : describe(raw))
  }
  return { title, lines }
}

export function questions(prompt: Extract<Decision['prompt'], { kind: 'form' }>) {
  const items = parse(prompt.text)
  if (!Array.isArray(items)) return { title: prompt.text, fields: prompt.fields }
  return { title: '请逐项回答', fields: prompt.fields.map(field => {
    const options = items.find(q => q.id === field.fieldId)?.options
    return options ? { ...field, options: options.map((o: { label: string }) => o.label) } : field
  }) }
}

export function directAnswer({prompt,impact}:Decision){
  if(prompt.kind==='form'){
    if(prompt.fields.length!==1)return false
    const field=prompt.fields[0]
    return field.type==='choice'||field.type==='boolean'
  }
  if(prompt.kind!=='question'||!prompt.options?.length)return false
  const raw=parse(impact)
  const question=Array.isArray(raw)?raw[0]:raw
  return !question?.multiSelect && !question?.isOther && !question?.isSecret
}
