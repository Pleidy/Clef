import { join } from 'node:path'

import version from './version.json' with { type: 'json' }

export * from './checks.ts'
export { editTarget, toolUpdates } from './tools.ts'

export const releaseSeries = version.series
export const buildNumber = version.buildNumber
export const productVersion = version.version
export const namespace = 'com.clef'
export const productName = 'Clef'
export const bundleId = `${namespace}.app`
export const scheme = 'clef'
export const cliName = scheme
export const mcpName = scheme
export const dataVariable = 'CLEF_DATA_DIR'
export const engineLabel = (version: number) => `${namespace}.clefd.v${version}`
export const engineSocket = (version: number) => `${engineLabel(version)}.sock`
export const updateSocket = (version: number) => `${namespace}.update.v${version}.sock`

const batchLookup = 'agent_batch 回执的 started 仅含 attempt ID。用 run_id 调用 agent_list_sessions，按 attempt 匹配 session 和 title 后生成'
export const sessionEntry = '简明列出每个子会话的 session_id 和 title，附 [桌面端打开](clef://session/<session_id>)，用实际会话 ID 替换 <session_id>。' + batchLookup + '链接。'

export function claudeSessionInstructions(text: string) {
  return text.replace(sessionEntry,
    '简明列出每个子会话的 session_id 和 title。为每个会话单独附一个 bash 代码块，用实际会话 ID 替换 <session_id>，块内只写这一行：\n' +
    "```bash\nopen 'clef://session/<session_id>'\n```\n" +
    '用户点击「在终端运行」即可在 Clef 中打开该会话。不要写成 clef:// 链接，Claude 中无法点击打开。' + batchLookup + '命令。')
}

export function dataDirectory(home: string) {
  return join(home, 'Library', 'Application Support', productName)
}

// Only the last component of an Antigravity variant encodes an effort.
// Keep the wire spelling and leave e.g. orchestrator-neon intact.
export function splitAgyModel(id: string): { model: string; effort?: string } {
  const match = /^(.+)-(none|minimal|low|medium|high|xhigh|max|ultra|persistent)$/i.exec(id)
  return match ? { model: match[1]!, effort: match[2]! } : { model: id }
}

export function normalizeAgyExecution<T extends { routeId: string; model?: string; effort?: string }>(value: T): T {
  if (value.routeId !== 'agy' || !value.model) return value
  const { model, effort } = splitAgyModel(value.model)
  return effort ? { ...value, model, effort: value.effort || effort } : value
}

export const geminiEnvironment = ['GEMINI_CLI_HOME', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_MODEL',
  'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION', 'GOOGLE_APPLICATION_CREDENTIALS']

// Existing custom routes keep their IDs when a native driver gains the same name.
export function hasGeminiRoute(routes?: { id: string; name?: string; bindings?: { routeId: string }[] }[]) {
  return routes?.some(p => [p.id, p.name, ...p.bindings?.map(b => b.routeId) ?? []]
    .some(value => value?.replace(/\s/g, '').toLowerCase() === 'gemini'))
}

type Provider = { modelProfiles?: { id: string; model?: string; effort?: string }[] }

// Both the desktop and the engine read settings.json and may write it back.
export function normalizeProviderSettings(settings: { providers?: Record<string, Provider>; customProviders?: Provider[] }) {
  const { providers, customProviders } = settings
  let changed = false
  if (providers?.antigravity) {
    const { antigravity, agy } = providers
    providers.agy = { ...antigravity, ...agy }
    const current = agy?.modelProfiles
    if (current && antigravity.modelProfiles) {
      current.push(...antigravity.modelProfiles.filter(old => !current.some(p => p.id === old.id)))
    }
    delete providers.antigravity
    changed = true
  }
  for (const provider of [...Object.values(providers ?? {}), ...customProviders ?? []]) {
    for (const profile of provider.modelProfiles ?? []) {
      if (provider === providers?.agy && profile.model) {
        const split = splitAgyModel(profile.model)
        if (split.effort) {
          profile.model = split.model
          profile.effort ||= split.effort
          changed = true
        }
      }
      for (const key of ['model', 'effort'] as const) {
        if (profile[key] !== '') continue
        delete profile[key]
        changed = true
      }
    }
  }
  return changed
}
