const hidden = [
  '<environment_context>', '# AGENTS.md', '<permissions instructions>', '<system-reminder>',
  '<local-command-caveat>', '<command-message>', '<command-name>', '<command-args>',
  '<local-command-stdout>', '<local-command-stderr>', '<user_instructions>',
  '<developer_instructions>', '<collaboration_mode>', '<turn_aborted>',
]

export function isHiddenUserEnvelope(text: string) {
  const start = text.trimStart()
  return hidden.some(prefix => start.startsWith(prefix))
}

export function parseSystemNotification(raw: string) {
  const match = /^<(task-notification|subagent_notification)>([\s\S]*)<\/\1>$/.exec(raw.trim())
  if (!match) return
  const kind = match[1] === 'task-notification' ? 'task' : 'subagent'
  const body = (match[2] ?? '').trim()
  let toolUseId = /<tool-use-id>(.*?)<\/tool-use-id>/.exec(body)?.[1]?.trim()
  const result = /<result>([\s\S]*?)<\/result>/.exec(body)?.[1]?.trim()
  let status = /<status>([\s\S]*?)<\/status>/.exec(body)?.[1]?.trim()
  let summary = /<summary>([\s\S]*?)<\/summary>/.exec(body)?.[1]?.trim()
  let outputFile = /<output-file>([\s\S]*?)<\/output-file>/.exec(body)?.[1]?.trim()
  // Codex encodes the agent result as {"status":{"completed":"…"}}.
  if (kind === 'subagent' && body.startsWith('{')) {
    try {
      const data = JSON.parse(body)
      if (typeof data.status === 'string') status = data.status
      else if (data.status) {
        const key = Object.keys(data.status)[0]
        if (key) {
          status = key
          summary = data.status[key]
        }
      }
      toolUseId = data.tool_use_id ?? data.agent_id ?? toolUseId
      summary = data.summary ?? summary
      outputFile = data.output_file ?? outputFile
    } catch { /* The envelope still identifies a system message. */ }
  }
  return { kind, status, summary, outputFile, raw, ...(toolUseId && {toolUseId}), ...(result && {result}) }
}
