type Input = { command?: string; path?: string; filePath?: string; file_path?: string }
type Change = { path: string; diff?: string }
type Call = {
  id?: string; toolCallId?: string; toolName?: string; title?: string; name?: string; kind?: string
  status?: string; rawInput?: Input; input?: Input; args?: Input; locations?: Change[]
  rawOutput?: unknown; result?: unknown; isError?: boolean
}
type Frame = Call & {
  type?: string; event?: string; method?: string; parent_tool_use_id?: string
  params?: { update?: Call & { sessionUpdate: string } }
  message?: { content?: (Call & { type: string; tool_use_id?: string; is_error?: boolean; content?: unknown })[] }
  item?: Call & { type: string; command?: string; changes?: Change[]; aggregated_output?: string; exit_code?: number }
  part?: { callID?: string; tool?: string; state?: Call & { output?: string } }
  step_update?: Call & { step_type?: string; tool_call?: Call }
}
type Tool = {
  type: string; id: string; tool?: string; command?: string; changes?: Change[]; arguments?: Input
  status?: string; aggregatedOutput?: string; exitCode?: number; result?: unknown
}

// ACP updates and Pi/Claude results can carry only the original call ID.
export function toolUpdates() {
  const active = new Map<string, Tool>()
  return (value: object) => {
    const frame = value as Frame
    const updates: Tool[] = []
    function add(id: string | undefined, call: Call, done = false, changes?: Change[], exitCode?: number) {
      if (!id) return
      const prior = active.get(id)
      const tool = call.toolName ?? call.name ?? call.title ?? prior?.tool
      const input = call.rawInput ?? call.input ?? call.args ?? prior?.arguments
      const command = input?.command ?? prior?.command
      const path = input?.file_path ?? input?.filePath ?? input?.path
      const edit = /^(write|edit|multiedit|write_file|edit_file|apply_patch|delete|move)$/i.test(call.kind ?? tool ?? '')
      changes ??= edit ? (path ? [{ path }] : call.locations) : undefined
      changes ??= prior?.changes
      const type = changes ? 'fileChange' : command || call.kind === 'execute' ? 'commandExecution' : prior?.type ?? 'dynamicToolCall'
      const failed = call.isError || call.status === 'failed' || call.status === 'error' || !!exitCode
      const status = failed ? 'failed' : done || call.status === 'completed' ? 'completed' : 'running'
      const result = call.rawOutput ?? call.result
      const item = { id, type, tool, command, changes, status, arguments: input, result, exitCode,
        aggregatedOutput: type === 'commandExecution' && typeof result === 'string' ? result : undefined }
      updates.push(item)
      if (status === 'running') active.set(id, item)
      else active.delete(id)
    }
    const { type, item, part, step_update: step } = frame
    const update = frame.params?.update
    if (frame.method === 'session/update' && (update?.sessionUpdate === 'tool_call' || update?.sessionUpdate === 'tool_call_update')) {
      add(update.toolCallId, update)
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
    } else if (frame.event === 'step_update' && step?.step_type?.startsWith('tool')) {
      const call = step.tool_call ?? step
      add(call.toolCallId ?? call.id, call, step.step_type === 'tool_result')
    } else if (!frame.parent_tool_use_id && Array.isArray(frame.message?.content)) {
      for (const block of frame.message.content) {
        if (block.type === 'tool_use') add(block.id, block)
        if (block.type === 'tool_result' && block.tool_use_id && active.has(block.tool_use_id)) {
          add(block.tool_use_id, { result: block.content, isError: block.is_error }, true)
        }
      }
    }
    return updates
  }
}
