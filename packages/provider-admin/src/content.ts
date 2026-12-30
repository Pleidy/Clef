import { isHiddenUserEnvelope, parseSystemNotification } from '@clef/contracts'

type Row = Record<string,any>
export function textOf(content: string | Row[]) {
  return typeof content === 'string' ? content : Array.isArray(content) ? content.map(c => typeof c==='string'?c:c.text).filter(Boolean).join('\n') : ''
}

export function replies(text:string): {question:string,answer:string}[] {
  const match = /<send_user_message_question_reply>([\s\S]*?)<\/send_user_message_question_reply>/.exec(text)
  if (!match) return []
  try { return JSON.parse(match[1]) } catch { return [] }
}

export function userText(raw:string, human=false) {
  const text = raw.replace(/<in-app-browser-context\b[^>]*>[\s\S]*?<\/in-app-browser-context>/g,'')
    .replace(/<\/?pasted_content\b[^>]*>/g,'')
    .replace(/<send_user_message_question_reply>[\s\S]*?<\/send_user_message_question_reply>/g,s=>replies(s).map(r=>r.answer).join('\n'))
  if (human || raw.trimStart().startsWith('<pasted_content')) return text===raw ? raw : text.trim()
  const clean = text.replace(/<(environment_context|skill|external_codex_apps_\w+|system-reminder|permissions instructions|user_instructions|developer_instructions|collaboration_mode|turn_aborted)\b[^>]*>[\s\S]*?<\/\1>/g,'')
  if (isHiddenUserEnvelope(clean) || /^\s*(?:<skill\b|<external_codex_apps_|# (?:System|Instructions|Skills|Environment|Available tools)\b)/i.test(clean)) return ''
  return clean===raw ? raw : clean.trim()
}

// Claude attaches the artifact viewer's state to the start of a human message.
// Require the complete envelope and its JSON line so pasted examples stay intact.
function withoutArtifactContext(text:string) {
  const prefix = /^\s*<artifact-view-context\s+artifact="[^"\r\n]+">\s*(\{[^\r\n]*\})\r?\n[\s\S]*?<\/artifact-view-context>(?:[ \t]*\r?\n)*[ \t]*/
  for (;;) {
    const match = prefix.exec(text)
    if (!match) return text
    try {
      const { context } = JSON.parse(match[1])
      if (!context || typeof context !== 'object' || Array.isArray(context)) return text
    } catch { return text }
    text = text.slice(match[0].length)
  }
}

export function claudeUser(row:Row) {
  const input=claudeInput(row)
  return typeof input==='string' ? input : ''
}

export function claudeInput(row:Row) {
  if (row.isMeta || row.isCompactSummary || row.isVisibleInTranscriptOnly || ['task-notification','coordinator'].includes(row.origin?.kind)) return ''
  const text = textOf(row.message?.content)
  if (interrupted(text)) return ''
  if (row.origin?.kind==='human') {
    const body=withoutArtifactContext(text.replace(/^(?:\s*<system-reminder>[\s\S]*?<\/system-reminder>\s*)+/,''))
    const command=/^<command-name>(.*?)<\/command-name>/.exec(body)
    if (command) {
      const args=/<command-args>([\s\S]*?)<\/command-args>/.exec(body)?.[1].trim()
      return ['/'+command[1].trim().replace(/^\//,''),args].filter(Boolean).join(' ')
    }
    const bash=/^<bash-input>([\s\S]*?)<\/bash-input>/.exec(body)
    if (bash) {
      const command=bash[1].trim()
      const pane=/^<bash-stdout>([\s\S]*?)(?:\r?\n)?\[[^[\]]*typed into the terminal pane[^[\]]*\]<\/bash-stdout><bash-stderr>([\s\S]*?)<\/bash-stderr>/.exec(body.slice(bash[0].length))
      if (pane) return {command,output:[pane[1],pane[2]].filter(Boolean).join('\n')}
      return '! '+command
    }
    if (/^<bash-(stdout|stderr)>/.test(body)) return ''
    return userText(body,true)
  }
  if (parseSystemNotification(text)) return ''
  return userText(withoutArtifactContext(text))
}
export const interrupted = (text:string) => /^\[Request interrupted by user.*\]$/.test(text.trim())

const hiddenDirectives = new Set(['browser-complete'])
export function codexText(text:string) {
  let fence = ''
  return text.split('\n').filter(line=>{
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (marker && (!fence || marker.startsWith(fence))) fence = fence ? '' : marker
    const directive = /^\s*::([\w-]+)\{.*\}\s*$/.exec(line)
    return fence || !directive || !hiddenDirectives.has(directive[1])
  }).join('\n')
}

export function summary(name:string,input:Row,file?:string):string {
  const command = input.command ?? input.cmd ?? input.CommandLine
  if (Array.isArray(command)) return /^-[a-z]*c$/.test(command[1]) ? command[2] : command.join(' ')
  const value = command || input.file_path || input.filePath || input.path || input.Path || file || input.url || input.query ||
    input.pattern || input.skill || input.skill_name || input.description || input.code || Object.values(input).find(v=>v!=null && String(v).trim())
  const text = typeof value==='object'?JSON.stringify(value):String(value ?? name)
  if (['exec','js','wait'].includes(name)) return text.split(/\n|;/).map(s=>s.trim()).find(s=>s && !s.startsWith('//')) ?? name
  return text
}

const pollingTools = new Set(['write_stdin','clock__curr_time','context__remaining','context__remaining_tokens','get_remaining_context'])

export function codexWrapper(name:string,input:Row) {
  const code=String(input.input ?? input.code ?? '')
  const tools=[...code.matchAll(/\btools\.(\w+)\s*\(/g)].map(m=>m[1])
  if (name==='wait' || tools.length && tools.every(tool=>pollingTools.has(tool))) return {hidden:true}
  if (name==='exec' && !tools.length) return {name:'script',summary:code}
  const cmd=/\btools\.exec_command\s*\(\s*\{[\s\S]*?\b(?:cmd|command)\b["']?\s*:\s*(["'`])((?:\\[\s\S]|(?!\1)[^\\])*)\1/.exec(code)
  if (cmd) return {name:'exec_command',summary:cmd[2].replace(/\\([nrt"'\\`])/g,(_,c)=>c==='n'?'\n':c==='t'?'\t':c==='r'?'\r':c)}
  return {}
}

export function completedItem(p:Row) {
  const i=p.item
  const name = ({CommandExecution:'exec_command', FileChange:'apply_patch', McpToolCall:'mcp__'+i.server+'__'+i.tool,
    ImageView:'view_image', Extension:i.kind} as Record<string,string>)[i.type]
  if (!name) return
  const files = Object.entries<Row>(i.changes ?? {}).map(([path,c])=>{
    const patch:string = c.unified_diff ?? (c.content ?? '').replace(/\n$/,'').replace(/^/gm,c.type==='delete'?'-':'+')
    return {path:c.move_path || path, patch, additions:patch.match(/^\+(?!\+\+ )/gm)?.length ?? 0, deletions:patch.match(/^-(?!-- )/gm)?.length ?? 0}
  })
  const durationMs = i.duration ? Math.round(i.duration.secs*1000 + i.duration.nanos/1e6) :
    i.durationMs ?? (p.completed_at_ms>=p.started_at_ms?p.completed_at_ms-p.started_at_ms:undefined)
  const input = i.arguments ?? {command:i.command,path:i.path ?? i.savedPath,query:i.query,description:i.revisedPrompt,durationMs:i.durationMs}
  const output = i.aggregated_output ?? (i.stdout || i.stderr ? [i.stdout,i.stderr].filter(Boolean).join('\n') :
    textOf(i.result?.content ?? i.results) || i.error?.message || i.failure?.message || (typeof i.failure==='string'?i.failure:''))
  const actions:Row[]|undefined = i.command_actions ?? i.commandActions
  return {name,files,actions,exitCode:i.exit_code,summary:summary(name,input,files[0]?.path),durationMs,output,
    failed:!!(i.exit_code || i.status==='failed' || i.is_error || i.result?.isError || i.failure)}
}
