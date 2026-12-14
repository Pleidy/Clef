import type { TaskRoute } from '../ports'

// Parse only a direct user request. Never inspect attachments, tool output or pasted multi-line text.
export function delegation(input: string) {
  const text = input.trim()
  if (/[\r\n“”『』\x60"'<>]|(?:这句话|这条命令|是什么|什么意思|[?？])$/.test(text)) return
  const match = /^(?:请(?:帮我)?|帮我)?(?:派发|委派|分派|调用(?=\s*@[\w.-]+\s*子会话))\s*(?:给\s*)?(@?[\w.-]+|[一二两三四五六七八九十\d]+个?|多个|[\p{L}\d_.-]+?)?\s*(?:个)?子会话[，,：:\s]*(.*)$/iu.exec(text)
  if (!match || /^(?:是什么意思|是什么|什么意思|这句话|这条命令|的含义)/.test(match[2]) || /不要|禁止|取消|别派发|不派发|示例|日志/.test(text.split('子会话',1)[0])) return
  const [, name = '', content] = match
  const named = /^「([^「」]+)」[，,：:\s]*(.*)$/u.exec(content)
  if (/[「」]/.test(named?.[2] ?? content) || (named && !named[1].trim())) return
  const body = named?.[2] ?? content
  const count = name.replace(/个$/, '')
  if (/^[一二两三四五六七八九十多\d]+$/.test(count)) {
    if (named) return
    const jobs = body.replace(/^分别(?:处理|负责|完成)?/, '').split(/\s*(?:和|以及|、|，|,|；|;)\s*/).filter(Boolean)
    const size = count === '多' ? Math.max(2, jobs.length) : Number(count) || '零一二三四五六七八九十'.indexOf(count.replace('两', '二'))
    if (size !== 1) return { jobs, count: size, provider: '' }
  }
  return { ...(named && { profile:named[1].trim() }), jobs: [body], count: 1, provider: /^(一|1)个?$/.test(name) ? '' : name.replace(/^@/, '') }
}

// Resolve the provider before interpreting any task text as a saved shortcut.
// Both the composer preview and the dispatch action use this result.
export function resolveDelegation(input: string, routes: readonly TaskRoute[], target?: string) {
  const request = delegation(input)
  if (!request) return
  const matches = routes.filter(r => request.provider
    ? [r.id, r.name].some(s => s.toLowerCase() === request.provider.toLowerCase())
    : r.id === target)
  const route = matches.length === 1 ? matches[0] : undefined
  const presets = route?.presets ?? []
  const profile = 'profile' in request ? request.profile : undefined
  if (profile) {
    const key = (s: string) => s.toLowerCase().replace(/\s/g, '')
    const preset = presets.find(p => p.id === profile) ?? presets.find(p => key(p.alias) === key(profile))
    return { ...request, route, profile, preset }
  }
  if (request.count === 1) {
    const body = request.jobs[0]
    // Prefer the longest alias when e.g. both 编排 and 编排复核 exist.
    const preset = presets.filter(p => {
      const alias = p.alias.trim()
      if (p.id === 'default' || !alias || body.slice(0, alias.length).toLowerCase() !== alias.toLowerCase()) return false
      return !(/[a-z0-9_]$/i.test(alias) && /^[a-z0-9_]/i.test(body.slice(alias.length)))
    }).sort((a, b) => b.alias.trim().length - a.alias.trim().length)[0]
    if (preset) {
      const task = body.slice(preset.alias.trim().length).replace(/^[，,：:\s]+/u, '')
      return { ...request, route, profile: preset.alias, preset, jobs: [task] }
    }
  }
  return { ...request, route, profile, preset: presets.find(p => p.id === 'default') }
}

export const coordination = {
  zh: '用户已在 Clef 中指定了子会话，派发由应用处理。请仅确认收到，不重复派发或执行。',
  en: 'Clef handles this delegation. Acknowledge only, without starting additional work.',
}

export function displayedRequest(input: string, title: string) {
  const [lead, ...body] = input.split('\n')
  return Object.values(coordination).includes(lead) && body[0]?.trim().slice(0, 48) === title
    ? body.join('\n') : input
}
