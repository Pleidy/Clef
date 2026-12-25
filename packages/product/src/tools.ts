type Input = { run_in_background?: boolean; CommandLine?: string; StartLine?: number; EndLine?: number; query?: string; Action?: string; TaskId?: string; command?: string; path?: string; filePath?: string; file_path?: string; Path?: string; TargetFile?: string }
type Change = { path: string; diff?: string }
type Content = { type: 'content'; content: { type: string; text?: string } }
  | { type: 'diff'; path: string; oldText?: string | null; newText: string }

function change({ path, oldText, newText }: Extract<Content, { type: 'diff' }>): Change {
  const before = oldText ? oldText.replace(/\n$/, '').split('\n') : []
  const after = newText ? newText.replace(/\n$/, '').split('\n') : []
  const diff = [`@@ -1,${before.length} +1,${after.length} @@`,
    ...before.map(line => '-' + line), ...after.map(line => '+' + line)].join('\n')
  return { path, diff }
}

type Call = {
  id?: string; toolCallId?: string; toolName?: string; title?: string; name?: string; kind?: string
  status?: string; rawInput?: Input; input?: Input; args?: Input; locations?: Change[]
  rawOutput?: unknown; result?: unknown; isError?: boolean
}
type AgyTool = { tool_name?: string; parameters?: Input; output?: string; duration_seconds?: number }
type Frame = Call & {
  type?: string; event?: string; method?: string; parent_tool_use_id?: string
  params?: { toolCall?: Call & { content?: Content[] }; update?: Call & { sessionUpdate: string; content?: Content[] } }
  message?: { content?: (Call & { type: string; tool_use_id?: string; is_error?: boolean; content?: unknown })[] }
  item?: Call & { type: string; command?: string; changes?: Change[]; aggregated_output?: string; exit_code?: number }
  part?: { callID?: string; tool?: string; state?: Call & { output?: string } }
  step_update?: Call & AgyTool & { step_type?: string; tool_call?: Call; step_index?: number; state?: string
    tool_info?: AgyTool
    subagent_info?: { subagents: { role: string; initial_prompt: string; conversation_id?: string; log_uri?: string }[] } }
}
type Tool = {
  durationMs?: number; title?: string; prompt?: string; logUri?: string; kind?: string; paths?: string[]
  type: string; id: string; tool?: string; command?: string; changes?: Change[]; arguments?: Input
  status?: string; aggregatedOutput?: string; exitCode?: number; result?: unknown
}

export function editTarget(kind?: string, tool?: string, input?: Input) {
  const path = input?.file_path ?? input?.filePath ?? input?.path ?? input?.Path ?? input?.TargetFile
  const edit = /^(edit|delete|move)$/.test(kind ?? '') ||
    /^(write|edit|multiedit|write_file|edit_file|apply_patch|write_to_file|(multi_)?replace_file_content|delete|move)$/i.test(tool ?? '') ||
    tool === 'str_replace_editor' && ['create', 'str_replace', 'insert'].includes(input?.command ?? '')
  return { path, edit }
}

export function planTool(name?:string) {
  return name==='mcp__ccd_turn__update_plan' || name==='mcp__ccd_turn__wrap_up'
}

// ACP updates and Pi/Claude results can carry only the original call ID.
export function toolUpdates() {
  const active = new Map<string, Tool>()
  const locations = new Map<string, string[]>()
  let opening = false
  return (value: object) => {
    const frame = value as Frame
    const updates: Tool[] = []
    // Raw archives include ACP load replay before the open/resume response.
    if (frame.id === 'initialize' && !frame.method) opening = true
    if (!frame.method && (frame.id === 'resume' || frame.id === 'open')) opening = false
    function add(id: string | undefined, call: Call, done = false, changes?: Change[], exitCode?: number) {
      if (!id) return
      const prior = active.get(id)
      const tool = call.toolName ?? call.name ?? call.title ?? prior?.tool
      const input = call.rawInput ?? call.input ?? call.args ?? prior?.arguments
      const command = input?.command ?? prior?.command
      const { path, edit: editing } = editTarget(call.kind, tool, input)
      const edit = editing || prior?.type === 'fileChange'
      if (acp) {
        const paths = [...new Set([...(locations.get(id) ?? []), ...call.locations?.map(l => l.path) ?? [], ...(path ? [path] : [])])]
        if (paths.length) locations.set(id, paths)
        const edits = new Map<string, Change>()
        if (edit) for (const path of paths) edits.set(path, { path })
        for (const file of [...prior?.changes ?? [], ...changes ?? []]) {
          const matches = file.path.includes('/') ? [] : paths.filter(p => p.endsWith('/' + file.path))
          const path = matches.length === 1 ? matches[0]! : file.path
          edits.set(path, { ...file, path })
        }
        if (edits.size) changes = [...edits.values()]
      }
      changes ??= edit ? (path ? [{ path }] : call.locations) : undefined
      changes ??= prior?.changes
      const type = changes || edit ? 'fileChange' : command || call.kind === 'execute' ? 'commandExecution' : prior?.type ?? 'dynamicToolCall'
      const failed = call.isError || call.status === 'failed' || call.status === 'error' || !!exitCode
      const status = failed ? 'failed' : done || call.status === 'completed' ? 'completed' : 'running'
      const result = call.rawOutput ?? call.result ?? (acp ? prior?.result : undefined)
      const item = { id, type, tool, command, changes, status, arguments: input, result, exitCode,
        kind: call.kind ?? prior?.kind, paths: locations.get(id),
        aggregatedOutput: type === 'commandExecution' && typeof result === 'string' ? result : undefined }
      updates.push(acp && status !== 'completed' ? { ...item, changes: undefined } : item)
      if (status === 'running') active.set(id, item)
      else {
        active.delete(id)
        locations.delete(id)
      }
    }
    const { type, item, part, step_update: step } = frame
    const update = frame.params?.update
    const acp = frame.method === 'session/request_permission' ? frame.params?.toolCall
      : frame.method === 'session/update' && (update?.sessionUpdate === 'tool_call' || update?.sessionUpdate === 'tool_call_update') ? update : undefined
    if (acp) {
      if (opening) return []
      const text: string[] = [], changes: Change[] = []
      for (const block of acp.content ?? []) {
        if (block.type === 'diff') changes.push(change(block))
        if (block.type === 'content' && block.content.type === 'text' && block.content.text) text.push(block.content.text)
      }
      add(acp.toolCallId, { ...acp, rawOutput: text.length ? text.join('\n') : acp.rawOutput }, false, changes.length ? changes : undefined)
    } else if (type?.startsWith('tool_execution_')) {
      add(frame.toolCallId, frame, type === 'tool_execution_end')
    } else if ((type === 'item.started' || type === 'item.completed') && item) {
      if (item.type === 'command_execution' || item.type === 'file_change' || item.type === 'mcp_tool_call') {
        add(item.id, { ...item, input: { command: item.command }, result: item.aggregated_output },
          type === 'item.completed', item.changes, item.exit_code)
      }
    } else if (type === 'tool_use' && part?.state) {
      add(part.callID, { ...part.state, toolName: part.tool, result: part.state.output })
    } else if (type === 'tool_call' || type === 'tool_result') {
      add(frame.toolCallId ?? frame.id, frame, type === 'tool_result')
    } else if (frame.event === 'step_update' && step?.step_type === 'subagent' && step.state === 'DONE') {
      for (const agent of step.subagent_info?.subagents ?? []) {
        if (!agent.conversation_id) continue
        updates.push({ type: 'subAgentActivity', tool: 'invoke_subagent', id: 'agy:' + agent.conversation_id,
          title: agent.role, prompt: agent.initial_prompt, logUri: agent.log_uri, status: 'started' })
      }
    } else if (frame.event === 'step_update' && step?.step_type === 'tool' && step.step_index != null) {
      const id = 'step:' + step.step_index
      const info = step.tool_info
      const parameters = info?.parameters ?? step.parameters
      const output = info?.output
      const done = step.state === 'DONE'
      const toolName = info?.tool_name ?? step.tool_name ?? active.get(id)?.tool
      const exit = done && toolName === 'run_command' && typeof output === 'string'
        ? /^(?:Duration: [\d.]+s\r?\n)?Command exited with code (\d+)\.(?:\r?\n|$)/.exec(output) : null
      add(id, { toolName, input: parameters && { ...parameters, command: parameters.CommandLine },
        result: output }, done, undefined, exit ? Number(exit[1]) : undefined)
      const update = updates[0]!
      const input = update.arguments
      const lines = input?.StartLine == null ? '' : ':' + input.StartLine + (input.EndLine == null ? '' : '-' + input.EndLine)
      const detail = input?.Path ? input.Path + lines : input?.query ?? [input?.Action, input?.TaskId].filter(Boolean).join(' ')
      update.title = update.command ?? [update.tool, detail].filter(Boolean).join(' · ')
      const seconds = step.duration_seconds ?? info?.duration_seconds
      if (seconds != null) update.durationMs = Math.round(seconds * 1000)
    } else if (frame.event === 'step_update' && step?.step_type?.startsWith('tool')) {
      const call = step.tool_call ?? step
      add(call.toolCallId ?? call.id, call, step.step_type === 'tool_result')
    } else if (!frame.parent_tool_use_id && Array.isArray(frame.message?.content)) {
      for (const block of frame.message.content) {
        if (block.type === 'tool_use' && !planTool(block.name)) add(block.id, block)
        if (block.type === 'tool_result' && block.tool_use_id && active.has(block.tool_use_id)) {
          const tool = active.get(block.tool_use_id)!
          const text = Array.isArray(block.content) ? block.content.map(part => part.text).join('\n') : block.content
          const foreground = tool.tool === 'Bash' && !tool.arguments?.run_in_background &&
            !/running in (?:the )?background/i.test(String(text))
          add(block.tool_use_id, { result: block.content, isError: block.is_error }, true,
            undefined, foreground ? block.is_error ? 1 : 0 : undefined)
        }
      }
    }
    return updates
  }
}
