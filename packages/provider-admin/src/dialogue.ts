import { createHash } from 'node:crypto'
import { constants, open, stat } from 'node:fs/promises'
import { claudeUser, codexText, codexWrapper, completedItem, interrupted, replies, summary, textOf, userText } from './content.ts'
import { mergeChange } from './turns.ts'
import { parseSystemNotification, type AdminResult, type ExternalFileChange, type ExternalImage, type ExternalMessageMeta, type ExternalTool } from '@clef/contracts'

type Detail = Extract<AdminResult, { kind: 'detail' }>
type RecordLine = Record<string, any>
type Change = ExternalFileChange

// Record byte ranges only. Large inline images must not stay in the dialogue cache.
export type InlinePhoto = {size:number, read(offset:number,length:number):Promise<Buffer>}
export const phoneOutputs = new WeakMap<Detail['messages'][number],Record<string,string>>()
export const photos = new WeakMap<Detail['messages'][number],ExternalImage[]>()
export const photoSource = new WeakMap<ExternalImage,InlinePhoto>()

function source(file:string,ino:number,position:number,size:number):InlinePhoto {
  return {size,async read(offset,length){
    await using fd=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW)
    if((await fd.stat()).ino!==ino)throw Error('图片不可用')
    const start=Math.floor(offset/3)*4
    const data=Buffer.alloc(Math.ceil((offset+length)/3)*4-start)
    const {bytesRead}=await fd.read(data,0,data.length,position+start)
    return Buffer.from(data.toString('ascii',0,bytesRead),'base64').subarray(offset%3,offset%3+length)
  }}
}
function imageData(part:RecordLine){
  if(part.type==='image' && part.source?.type==='base64')return {mime:part.source.media_type,data:part.source.data}
  if(part.type==='input_image' && typeof part.image_url==='string' && part.image_url.startsWith('data:image/')){
    const at=part.image_url.indexOf(';base64,')
    if(at>0)return {mime:part.image_url.slice(5,at),data:part.image_url.slice(at+8)}
  }
}

export function claudeMessage(row: RecordLine) {
  return row.type === 'user' || row.type === 'assistant'
}

export function timeline(rows: RecordLine[], claude: boolean, agent = false) {
  const main = rows.filter(r => (agent || !r.isSidechain) && (!claude || claudeMessage(r) || r.type === 'system'))
  if (!claude) {
    const kept: RecordLine[] = [], starts: number[] = []
    for (const r of main) {
      const p = r.payload
      if (r.type === 'event_msg' && p?.type === 'thread_rolled_back') {
        const cut = starts.splice(Math.max(0, starts.length - p.num_turns))[0]
        if (cut !== undefined) kept.length = cut
      } else {
        if (r.type === 'response_item' && p?.role === 'user' && userText(textOf(p.content)) && !parseSystemNotification(textOf(p.content))) starts.push(kept.length)
        kept.push(r)
      }
    }
    return kept
  }
  const questions = new Map<string | null, RecordLine>()
  const removed = new Set<RecordLine>()
  for (const row of main) {
    if (!question(row)) continue
    const prior = questions.get(row.parentUuid)
    if (prior) removed.add(prior)
    questions.set(row.parentUuid, row)
  }
  if (!removed.size) return main
  const discarded = new Set<string>()
  return main.filter(row => {
    const drop = removed.has(row) || discarded.has(row.parentUuid ?? row.logicalParentUuid)
    if (row.uuid) {
      if (drop) discarded.add(row.uuid)
      else discarded.delete(row.uuid)
    }
    return !drop
  })
}

function question(row: RecordLine) {
  if (row.type !== 'user' || !('parentUuid' in row) || row.isMeta || row.isCompactSummary || row.message?.role !== 'user') return false
  const content = row.message.content
  if (Array.isArray(content) && content.some(part => part.type === 'tool_result')) return false
  return !!claudeUser(row)
}

function changes(name: string, input: RecordLine): Change[] {
  if (name === 'apply_patch') {
    const patch = String(input.patch ?? input.input)
    return [...patch.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)\n([\s\S]*?)(?=^\*\*\* (?:Update|Add|Delete) File:|^\*\*\* End Patch|$(?![\s\S]))/gm)]
      .map(([, path, body]) => ({ path, patch: body, additions: body.match(/^\+/gm)?.length ?? 0, deletions: body.match(/^-/gm)?.length ?? 0 }))
  }
  if (!['Write', 'Edit', 'MultiEdit'].includes(name) || !input.file_path) return []
  const change = { path: input.file_path, additions: 0, deletions: 0, patch: '' }
  for (const part of input.edits ?? [input]) {
    for (const [key, value] of [['deletions', part.old_string], ['additions', part.new_string ?? part.content]] as const) {
      if (!value) continue
      const lines = value.replace(/\n$/, '').split('\n')
      change[key] += lines.length
      for (const line of lines) change.patch += (key === 'additions' ? '+' : '-') + line + '\n'
    }
  }
  return [change]
}

export function dialogue(rows: RecordLine[], result: Detail) {
  appendDialogue(result)(rows)
}

export function appendDialogue(result: Detail) {
  const claude = result.session.driver === 'claude'
  type Message = Detail['messages'][number]
  type Operation = NonNullable<ReturnType<typeof completedItem>>
  type Call = {tool:ExternalTool, at:number, files:Change[], meta:ExternalMessageMeta, index:number, slot:number, wrapper?:boolean, inner?:Operation[]}
  const calls = new Map<string,Call>()
  const processes = new Map<string,string>()
  const hidden = new Map<string,{tool:ExternalTool,at:number}>()
  const known = new Map<string,Call>()
  const questions = new Map<string,NonNullable<Message['questions']>>()
  const total = new Map<string,Change>()
  result.files = undefined
  for (const m of result.messages) for (const file of m.meta?.files ?? []) mergeChange(total,file)
  const authoritative = new Map<string,Message>()
  const pendingImages=new Map<string,Message>()
  const candidates = new Map<string,Message[]>()
  let turnId = ''
  let current:Message | undefined
  let start: number | undefined, active = false
  const usage = new Map<string, number>()
  let changed = 0
  let last: Detail['messages'][number] | undefined
  let steps: ExternalMessageMeta['steps']
  function finish(at: number, duration?: number, state:Message['state']='completed', error?:string) {
    const end = last ?? current
    if (end) {
      if (at>=0) end.endedAt = at
      if (state!=='completed' || !end.state) end.state = state
      if (error) end.error = error
    }
    changed = Math.min(changed, Math.max(0, result.messages.length - 1))
    active = false
    for (const [id,call] of calls) {
      const {index,slot}=call
      if (call.inner?.length) { complete(id,false,at,''); continue }
      changed = Math.min(changed, index)
      result.messages[index].meta!.tools![slot].status = 'stopped'
    }
    calls.clear()
    hidden.clear()
    if (last && (duration != null || start != null && at >= start)) (last.meta ??= {}).durationMs = duration ?? at - start!
  }
  function tail(message:Message,slot:number,value:string) {
    const outputs=phoneOutputs.get(message) ?? {}
    outputs[slot]=value.slice(-2048)
    phoneOutputs.set(message,outputs)
    if (value.length>2048) (message.outputLengths ??= {})[slot]=value.length
  }
  function complete(id: string, failed: boolean, at: number, output: string, exitCode?:number, notification=false) {
    const skipped=hidden.get(id)
    if (skipped) {
      hidden.delete(id)
      if (!failed) return
      const {tool}=skipped
      tool.status='failed'
      if (at>=skipped.at) tool.durationMs=at-skipped.at
      last={role:'assistant',text:'',meta:{tools:[tool]},outputs:{0:output},...(at>=0 && {at})}
      result.messages.push(last)
      return
    }
    const call = notification ? known.get(id) : calls.get(id)
    if (!call) return
    if (!failed && call.wrapper && !call.inner && call.tool.name!=='script') {
      const session=/(?:Process running with session ID\s+|"session_id":\s*"?)(\d+)/i.exec(output)?.[1]
      if (session) {
        processes.set(session,id)
        call.wrapper=false
        return
      }
    }
    changed = Math.min(changed, call.index)
    calls.delete(id)
    const message = result.messages[call.index]
    if (call.inner?.length) {
      call.meta.tools = []
      for (const op of call.inner) addCompleted(op,message)
      call.inner = undefined
      return
    }
    if (call.tool.name==='spawn_agent' && !notification) {
      const agent=/"agent_id":\s*"([^"]+)"/.exec(output)?.[1]
      if (agent) known.set(agent,call)
    }
    if (exitCode!=null) (message.exitCodes ??= {})[call.slot]=exitCode
    if (output) {
      if (failed || notification || dispatch(call.tool)) {
        if (output.length>2048) (message.outputLengths ??= {})[call.slot]=output.length
        ;(message.outputs ??= {})[call.slot] = output
      } else tail(message,call.slot,output)
    }
    call.tool.status = failed ? 'failed' : 'done'
    if (at >= call.at) call.tool.durationMs = at - call.at
    if (!failed && !notification) for (const file of call.files) {
      ;(call.meta.files ??= []).push(file)
      mergeChange(total,file)
    }
  }
  function addCompleted(op:Operation,message:Message) {
    const meta = message.meta ??= {}
    const tools = meta.tools ??= []
    const slot = tools.length
    tools.push({name:op.name,summary:op.summary,durationMs:op.durationMs,status:op.failed?'failed':'done'})
    if (op.exitCode!=null) (message.exitCodes ??= {})[slot]=op.exitCode
    if (op.output) {
      if (op.failed) {
        if (op.output.length>2048) (message.outputLengths ??= {})[slot]=op.output.length
        ;(message.outputs ??= {})[slot]=op.output.slice(-2048)
      } else tail(message,slot,op.output)
    }
    if (!op.failed) for (const file of op.files) {
      ;(meta.files ??= []).push(file)
      mergeChange(total,file)
    }
  }
  function answered(items:NonNullable<Message['questions']>) {
    const index = result.messages.findLastIndex(m=>m.questions===items)
    if (index<0) return
    changed=Math.min(changed,index)
    result.messages[index].text=items.map(q=>[q.title,q.answer || '未回答'].join(' · ')).join('\n')
  }
  return (rows: RecordLine[]) => {
    changed = result.messages.length
    for (const r of rows) {
      const at = Date.parse(r.timestamp)
      const p = r.payload
      const bashOutput=claude && r.type==='user' && textOf(r.message?.content)
      if (bashOutput && /^<bash-(stdout|stderr)>/.test(bashOutput)) {
        if (current?.meta?.tools?.[0]?.name==='Bash') {
          const output=[...bashOutput.matchAll(/<bash-(stdout|stderr)>([\s\S]*?)<\/bash-\1>/g)].map(m=>m[2]).filter(Boolean).join('\n')
          const prior=phoneOutputs.get(current)?.[0]
          tail(current,0,[prior,output].filter(Boolean).join('\n'))
          current.meta.tools[0].status='done'
          changed=Math.min(changed,result.messages.indexOf(current))
          finish(at)
        }
        continue
      }
      if (r.isMeta || r.isCompactSummary || r.isVisibleInTranscriptOnly) continue
      const time = at>=0 ? {at} : {}
      if (p?.turn_id || p?.internal_chat_message_metadata_passthrough?.turn_id)
        turnId = p.turn_id ?? p.internal_chat_message_metadata_passthrough.turn_id
      if (claude && !claudeMessage(r)) {
        if (r.type === 'system' && r.subtype === 'turn_duration') finish(at, r.durationMs)
        continue
      }
      if (r.type === 'event_msg') {
        if (p.type === 'token_count') result.tokens = p.info?.total_token_usage?.total_tokens ?? result.tokens
        if (p.type === 'task_started') {
          turnId=p.turn_id ?? ''
          current=last=steps=undefined
          start=at>=0?at:undefined
          active=true
        }
        if (['task_complete', 'turn_aborted', 'task_failed'].includes(p.type)) finish(at, p.duration_ms,
          p.type==='turn_aborted'?'stopped':p.type==='task_failed'?'failed':'completed',p.error?.message ?? p.message ?? (typeof p.error==='string'?p.error:undefined))
        if (p.type==='item_completed') {
          const i=p.item
          if (i.type==='UserMessage') {
            const steer=!!turnId && authoritative.has(turnId)
            const text=userText(textOf(i.content),true)
            const pending=candidates.get(turnId) ?? []
            const match=pending.find(m=>m.text===text) ?? pending.find(m=>text && m.text.includes(text))
            for (const m of pending) {
              const index=result.messages.indexOf(m)
              changed=Math.min(changed,index)
              if (m===match) { m.text=text; m.human=true; continue }
              result.messages.splice(index,1)
              for (const call of known.values()) if (call.index>index) call.index--
            }
            candidates.delete(turnId)
            if (match) current=match
            else if (text || i.content?.some((part:RecordLine)=>/image/i.test(part.type))) {
              current={role:'user',text,human:true,...(steer && {steer:true}),...time}
              const pendingImage=pendingImages.get(turnId)
              if (pendingImage) {
                const images=photos.get(pendingImage)
                if (images) photos.set(current,images)
                pendingImages.delete(turnId)
              }
              result.messages.push(current)
              active=true
              last=undefined
            }
            if (current) {
              authoritative.set(turnId,current)
              if (!match) r.userMessage=current
            }
          } else {
            const op=completedItem(p)
            if (!op) continue
            const origin=i.type==='CommandExecution' ? processes.get(String(i.process_id)) : undefined
            const id=origin ?? i.id
            if (origin) processes.delete(String(i.process_id))
            const call=known.get(id) ?? [...calls.values()].findLast(c=>c.wrapper)
            if (call?.wrapper && (calls.has(id) || !known.has(id))) (call.inner ??= []).push(op)
            else if (call) {
              calls.delete(id)
              changed=Math.min(changed,call.index)
              const message=result.messages[call.index]
              call.meta.tools=[]
              if (call.meta.files) {
                delete call.meta.files
                total.clear()
                for (const m of result.messages) for (const file of m.meta?.files ?? []) mergeChange(total,file)
                result.files=undefined
              }
              delete message.exitCodes
              delete message.outputLengths
              delete message.outputs
              phoneOutputs.delete(message)
              addCompleted(op,message)
            } else {
              last={role:'assistant',text:'',...time}
              addCompleted(op,last)
              result.messages.push(last)
              active=true
            }
          }
        }
        continue
      }
      const item = claude ? r.message : r.type === 'response_item' && p
      if (!item) continue
      if (claude && item.usage) {
        const key = item.id ?? r.uuid
        const tokens = (item.usage.input_tokens ?? 0) + (item.usage.output_tokens ?? 0)
        result.tokens = (result.tokens ?? 0) + tokens - (usage.get(key) ?? 0)
        usage.set(key, tokens)
      }
      const raw = item.role==='assistant' || item.role==='user' ? textOf(item.content) : ''
      if (claude && (r.isApiErrorMessage || item.model==='<synthetic>')) {
        last={role:'assistant',text:raw,...time}
        result.messages.push(last)
        finish(at,undefined,'failed',raw)
        continue
      }
      if (item.role==='user') {
        if (claude && interrupted(raw)) { finish(at,undefined,'stopped'); continue }
        const note = r.origin?.kind==='human' ? undefined : parseSystemNotification(raw)
        if (note || ['task-notification','coordinator'].includes(r.origin?.kind)) {
          const id=note?.toolUseId ?? r.origin?.toolUseId
          if (id && known.has(id)) complete(id,note?.status==='failed',at,note?.result ?? note?.summary ?? raw,undefined,true)
          else if (raw) result.messages.push({role:'user',text:note?raw:'<task-notification><summary>'+raw+'</summary></task-notification>',...time})
          continue
        }
        const answers=replies(raw)
        if (answers.length) {
          let matched=false
          for (const answer of answers) {
            const group=[...questions.values()].findLast(g=>g.some(q=>q.title===answer.question))
            if (!group) continue
            group.find(q=>q.title===answer.question)!.answer=answer.answer
            answered(group)
            matched=true
          }
          if (matched) continue
        }
      }
      const parts: RecordLine[] = claude ? Array.isArray(item.content) ? item.content : [] : [item]
      const meta: ExternalMessageMeta = {}
      const asks:NonNullable<Message['questions']>[]=[]
      for (const part of parts) {
        if (['tool_result', 'function_call_output', 'custom_tool_call_output'].includes(part.type)) {
          const output = part.output ?? part.content
          const id=part.tool_use_id ?? part.call_id
          const value=textOf(output)
          const group=questions.get(id)
          if (group) {
            for (const q of group) {
              const title=q.title ?? ''
              const answer=r.toolUseResult?.answers?.[title] ?? value.split('"'+title+'"=')[1]?.split(/, "|\. You can now/)[0]
              if (answer) q.answer=String(answer)
            }
            answered(group)
            continue
          }
          const code=part.exit_code ?? output?.exit_code ?? (!claude ? /(?:Process exited with code |Exit code: |"exit_code":\s*)(-?\d+)/.exec(value)?.[1] : undefined)
          complete(id,!!part.is_error || part.status==='failed' || !!Number(code),at,value,code==null?undefined:Number(code))
        } else if (part.type === 'thinking' || part.type === 'reasoning') {
          const thought = part.thinking || textOf(part.summary) || textOf(part.content)
          if (thought) meta.thinking = [meta.thinking, thought].filter(Boolean).join('\n')
        } else if (['tool_use', 'function_call', 'custom_tool_call'].includes(part.type)) {
          const name = part.name
          let input = part.input ?? part.arguments ?? {}
          if (typeof input === 'string') {
            try { input = JSON.parse(input) } catch { input = { input } }
          }
          const id=part.call_id ?? part.id
          if (name==='AskUserQuestion' || name==='request_user_input_async') {
            const group=(input.questions ?? []).map((q:RecordLine)=>({title:q.question ?? q.title,
              options:(q.options ?? []).map((o:RecordLine|string)=>typeof o==='string'?o:o.label)}))
            questions.set(id,group)
            asks.push(group)
            continue
          }
          const files = changes(name, input)
          const wrapper=!claude && ['exec','js','wait'].includes(name)
          const view=wrapper ? codexWrapper(name,input) : undefined
          const tool: ExternalTool = { name:view?.name ?? name, summary:view?.summary ?? summary(name,input,files[0]?.path), status:'running' }
          if (view?.hidden) {
            hidden.set(id,{tool,at})
            continue
          }
          ;(meta.tools ??= []).push(tool)
          const call={ tool, at, files, meta, wrapper, index: result.messages.length, slot: meta.tools!.length - 1 }
          calls.set(id,call)
          known.set(id,call)
          if (name === 'TodoWrite' || name === 'update_plan') {
            steps = meta.steps = (input.todos ?? input.plan ?? []).map((s: RecordLine) => ({
              title: s.content ?? s.step, status: s.status === 'completed' ? 'done' : s.status,
            }))
          }
        }
      }
      const text = item.role==='user' ? claude ? claudeUser(r) : userText(raw) : claude ? raw : codexText(raw)
      const images=Array.isArray(item.content) && item.content.some(imageData)
      if (!claude && item.role==='user' && authoritative.has(turnId)) {
        if (images) {
          const user=authoritative.get(turnId)!
          if (text===user.text || user.text && text.includes(user.text)) r.photoMessage=user
          else {
            r.photoMessage={role:'user',text}
            pendingImages.set(turnId,r.photoMessage)
          }
        }
        continue
      }
      if (item.role === 'user' && (text || (!raw && images))) {
        if (claude && active) finish(at)
        if (claude) { result.tokens = undefined; usage.clear() }
        if (claude || last || !active || start === undefined) start = at >= 0 ? at : undefined
        active = true
        last = steps = undefined
        current={ role:'user',text,...time,...(r.origin?.kind==='human' && {human:true}) }
        if (claude && raw.startsWith('<bash-input>')) current.meta={tools:[{name:'Bash',summary:text.slice(2),status:'running'}]}
        result.messages.push(current)
        if (!claude && turnId) {
          const list=candidates.get(turnId) ?? []
          list.push(current)
          candidates.set(turnId,list)
        }
      } else if (text || meta.thinking || meta.tools) {
        if (item.role === 'user') continue
        last = { role: 'assistant', text, ...time, ...(item.phase==='commentary' && {commentary:true}), ...(Object.keys(meta).length && { meta }) }
        result.messages.push(last)
        active = true
        if (claude ? ['end_turn', 'stop_sequence'].includes(item.stop_reason) : text && !meta.tools && item.phase !== 'commentary') finish(at)
      }
      for (const group of asks) {
        last={role:'assistant',text:'',questions:group,...time}
        result.messages.push(last)
        answered(group)
        active=true
      }
    }
    if (total.size && result.files?.length !== total.size) result.files = [...total.values()]
    result.live = active ? { active, startedAt: start, phase: calls.size ? 'working' : 'thinking', steps,
      tools: [...calls.values()].map(c => c.tool), thinking: last?.meta?.thinking } : { active }
    return changed
  }
}

export function dispatch(tool: Pick<ExternalTool,'name'|'summary'>) {
  return /(?:^|__)agent_(start|run|review|batch)$/.test(tool.name) || /\bclef\s+(?:agent[_ -])?(?:start|run|review|batch)\b/.test(tool.summary)
}

export function dialogueCache() {
  const files = new Map<string, ReturnType<typeof startFile>>()
  function startFile(session: Detail['session'], ino: number) {
    const detail: Detail = { kind: 'detail', session, messages: [], next: null }
    return { detail, append: appendDialogue(detail), ino, offset: 0, size: 0, modified: 0,
      links: [] as RecordLine[], questions: new Set<string | null>(), rollback: [] as Detail['messages'],
      expires: undefined as NodeJS.Timeout | undefined }
  }
  const states=new Map<string,{file:string,modified:number,state:string}>()
  async function externalState(id:string) {
    const known=states.get(id)
    if (!known) return
    if (known.state==='running' && Date.now()-known.modified>600000) return
    if ((await stat(known.file).catch(()=>undefined))?.mtimeMs===known.modified) return known.state
  }
  async function read(file: string, session: Detail['session']) {
    const info = await stat(file)
    const claude = session.driver === 'claude'
    let state = files.get(file)
    clearTimeout(state?.expires)
    if (!state || state.ino !== info.ino || info.size < state.size || info.size === state.size && info.mtimeMs !== state.modified)
      state = startFile(session, info.ino)
    const { detail, questions, rollback } = state
    let changed = detail.messages.length
    const previous = detail.revision
    if (info.size !== state.size) {
      await using fd = await open(file)
      const buffer = Buffer.allocUnsafe(Math.min(info.size - state.offset, 1024 * 1024))
      let tail = Buffer.alloc(0), position = state.offset
      while (position < info.size) {
        const { bytesRead } = await fd.read(buffer, 0, Math.min(buffer.length, info.size - position), position)
        if (!bytesRead) break
        position += bytesRead
        const chunk = tail.length ? Buffer.concat([tail, buffer.subarray(0, bytesRead)]) : buffer.subarray(0, bytesRead)
        let from = 0
        while (from < chunk.length) {
          const end = chunk.indexOf(10, from)
          if (end < 0 && position < info.size) break
          const begin=from
          let r
          try { r = JSON.parse(chunk.toString('utf8', from, end < 0 ? chunk.length : end)) }
          catch { if (end < 0) break }
          from = end < 0 ? chunk.length : end + 1
          if (!r || r.isSidechain) continue
          if (claude) {
            if (!claudeMessage(r) && r.type !== 'system') continue
            const ask = question(r)
            const link = { type: r.type, uuid: r.uuid, parentUuid: r.parentUuid, logicalParentUuid: r.logicalParentUuid,
              message: ask ? { role: 'user', content: 'q' } : undefined }
            state.links.push(link)
            if (ask && questions.has(r.parentUuid)) {
              const kept = timeline(state.links, true)
              const surviving = new Set(kept.map(l => l.messageIndex))
              detail.messages = detail.messages.filter((_, i) => surviving.has(i))
              let i = 0
              for (const row of kept) if (row.messageIndex !== undefined) row.messageIndex = i++
              state.links = kept
              state.append = appendDialogue(detail)
              changed = 0
            }
            if (ask) questions.add(r.parentUuid)
          } else if (r.type === 'event_msg' && r.payload.type === 'thread_rolled_back') {
            let count=r.payload.num_turns
            while (count && rollback.length) {
              const index=detail.messages.lastIndexOf(rollback.pop()!)
              if (index>=0) { detail.messages.length=index; count-- }
            }
            state.append = appendDialogue(detail)
            changed = 0
            continue
          }
          const before = detail.messages.length
          changed = Math.min(changed, state.append([r]))
          if (detail.messages.length > before || r.photoMessage || r.userMessage) {
            const message=r.photoMessage ?? r.userMessage ?? detail.messages[before]
            if (r.photoMessage && message.human) changed=Math.min(changed,detail.messages.indexOf(message))
            const content=claude?r.message?.content:r.payload?.content ?? r.payload?.item?.content
            if(message.role==='user' && Array.isArray(content)){
              const images:ExternalImage[]=[]
              for(const part of content){
                const photo=imageData(part)
                if(!photo || !/^image\/(png|jpe?g|webp|gif|heic)$/i.test(photo.mime))continue
                const at=chunk.subarray(begin,from).indexOf(photo.data)
                if(at<0)continue
                const ext=photo.mime.split('/')[1]
                const id=createHash('sha256').update(photo.data).digest('hex')
                const image={name:'图片.'+ext,file:id+'.'+ext}
                photoSource.set(image,source(file,info.ino,position-chunk.length+begin+at,Buffer.byteLength(photo.data,'base64')))
                images.push(image)
              }
              if(images.length)photos.set(message,images)
            }
            if (claude) state.links.at(-1)!.messageIndex = before
            else if (!r.photoMessage && !message.steer && message.role === 'user' && !parseSystemNotification(message.text)) rollback.push(message)
          }
        }
        tail = Buffer.from(chunk.subarray(from))
      }
      state.size = info.size
      state.offset = position - tail.length
      state.modified = info.mtimeMs
      detail.revision = [info.ino, info.size, info.mtimeMs].join('/')
    }
    const end=detail.messages.at(-1)
    const status=detail.live?.active ? (detail.live.tools?.length || session.writer || end?.meta?.thinking ? 'running' : undefined) :
      end?.state==='completed' ? 'succeeded' : end?.state
    if (status) states.set(session.nativeId,{file,modified:info.mtimeMs,state:status})
    else states.delete(session.nativeId)
    files.set(file, state)
    state.expires = setTimeout(() => files.delete(file), 15000).unref()
    return { detail, previous, changed }
  }
  return Object.assign(read,{externalState})
}
