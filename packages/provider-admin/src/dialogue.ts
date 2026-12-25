import { bookkeeping } from '@clef/product/process'
import { claudeChecklist, planSteps } from './checklist.ts'
import { setImmediate } from 'node:timers/promises'
import { chunks, lines, rolloutSources, rolloutFile, rolloutId, type HistoryBase } from './codex.ts'
import { createHash } from 'node:crypto'
import { constants, open, stat } from 'node:fs/promises'
import { claudeUser, codexText, codexWrapper, completedItem, interrupted, replies, summary, textOf, userText } from './content.ts'
import { missingHistory, mergeChange } from './turns.ts'
import { parseSystemNotification, type AdminResult, type ExternalFileChange, type ExternalImage, type ExternalMessageMeta, type ExternalTool } from '@clef/contracts'

type Detail = Extract<AdminResult, { kind: 'detail' }>
type RecordLine = Record<string, any>
type Change = ExternalFileChange

// Record byte ranges only. Large inline images must not stay in the dialogue cache.
export type InlinePhoto = {size:number, read(offset:number,length:number):Promise<Buffer>}
export const phoneOutputs = new WeakMap<Detail['messages'][number],Record<string,string>>()
export const photos = new WeakMap<Detail['messages'][number],ExternalImage[]>()
export const photoSource = new WeakMap<ExternalImage,InlinePhoto>()

// Desktop dialogue can identify the tool more precisely than the shared history record.
export const desktopTools = new WeakMap<object, Partial<ExternalTool>>()
export const desktopImages = new WeakMap<object,ExternalImage[]>()
export const desktopCommentary = new WeakSet<Detail['messages'][number]>()

const recentPhotos=new Map<string,Buffer>()
function source(file:string,ino:number,position:number,size:number,id:string,codex:boolean):InlinePhoto {
  return {size,async read(offset,length){
    const path=codex ? rolloutFile(file)! : file
    const cached=codex && recentPhotos.get(id)
    if(cached)return cached.subarray(offset,offset+length)
    if(path.endsWith('.zst') || codex && (await stat(path)).ino!==ino){
      const parts:Buffer[]=[]
      for await(const chunk of chunks(path,position,position+Math.ceil(size/3)*4))parts.push(chunk)
      const encoded=Buffer.concat(parts)
      if(createHash('sha256').update(encoded).digest('hex')!==id)throw Error('图片不可用')
      const data=Buffer.from(encoded.toString('ascii'),'base64')
      recentPhotos.set(id,data)
      while(recentPhotos.size>3 || [...recentPhotos.values()].reduce((n,p)=>n+p.length,0)>32*1024*1024)
        recentPhotos.delete(recentPhotos.keys().next().value!)
      return data.subarray(offset,offset+length)
    }
    await using fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW)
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

// Desktop addresses a recorded range. Phone previews read the same bytes via an opaque reference.
export function toolImageSource(line:Buffer,file:string,ino:number,position:number) {
  return (tool:ExternalTool,part:RecordLine)=>{
    const image=imageData(part)
    if (!image?.data) return
    const at=line.indexOf(image.data)
    if (at<0) return
    const ref=JSON.stringify([file,ino,position+at,image.data.length])
    const item={file:ref,name:image.mime.split('/')[1]}
    photoSource.set(item,source(file,ino,position+at,Buffer.byteLength(image.data,'base64'),ref,false))
    const images=desktopImages.get(tool) ?? []
    images.push(item)
    desktopImages.set(tool,images)
  }
}

// Large Codex prompts can contain tens of MB of base64. Keep the data in the
// original buffer, passing only its byte offset through the JSON decoder.
function promptJson(line:Buffer,images:Map<string,Buffer>) {
  const parts:string[]=[]
  let from=0,search=0
  for (;;) {
    const key=line.indexOf('"image_url":"data:image/',search)
    if(key<0)break
    const prefix=line.toString('ascii',key,key+64).match(/^"image_url":"data:image\/\w+;base64,/)
    if(!prefix){search=key+1;continue}
    const start=key+prefix[0].length
    const end=line.indexOf(34,start)
    if(end<0)break
    const id='@'+start
    images.set(id,line.subarray(start,end))
    parts.push(line.toString('utf8',from,start),id)
    search=from=end
  }
  parts.push(line.toString('utf8',from))
  return parts.join('')
}

export function claudeMessage(row: RecordLine) {
  return row.type === 'user' || row.type === 'assistant'
}

export function claudeTimeline(rows: RecordLine[]) {
  const main = rows.filter(r => claudeMessage(r) || r.type === 'system')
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

export function appendDialogue(result:Detail) {
  type Message = Detail['messages'][number]
  type Operation = NonNullable<ReturnType<typeof completedItem>>
  type Call = {tool:ExternalTool, at:number, files:Change[], meta:ExternalMessageMeta, index:number, slot:number, wrapper?:boolean, inner?:Operation[]}
  const checklist = claudeChecklist()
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
  const claude=result.session.driver==='claude'
  let turnId='',active=false
  let current:Message|undefined, last:Message|undefined, start:number|undefined, steps:ExternalMessageMeta['steps']
  let terminal:Message['state']
  const usage = new Map<string, number>()
  let changed = 0
  function finish(at: number, duration?: number, state:Message['state']='completed', error?:string) {
    const end = last ?? current
    if (end) {
      if (at>=0) end.endedAt = at
      if (state!=='completed' || !end.state) end.state = state
      if (error) end.error = error
    } else terminal=state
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
    outputs[slot]=value.length>2048 ? Buffer.from(value.slice(-2048)).toString() : value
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
    if (!notification && failed && call.tool.name==='Bash') desktopTools.delete(call.tool)
    call.tool.status = failed ? 'failed' : 'done'
    if (at >= call.at) call.tool.durationMs = at - call.at
    if (!failed && !notification) for (const file of call.files) {
      ;(call.meta.files ??= []).push(file)
      mergeChange(total,file)
    }
  }
  function addCompleted(op:Operation,message:Message,background=false) {
    const meta = message.meta ??= {}
    const tools = meta.tools ??= []
    const slot = tools.length
    const tool:ExternalTool={name:op.name,summary:op.summary,durationMs:op.durationMs,status:op.failed?'failed':'done'}
    tools.push(tool)
    if (background) desktopTools.set(tool,{name:'background_command'})
    else if (op.actions?.length) {
      if (op.actions.every(a=>a.type==='read' && a.path))
        desktopTools.set(tool,{name:'read_file',summary:op.actions.map(a=>a.path).join('\n')})
      else if (op.actions.every(a=>a.type==='search' || a.type==='listFiles' || a.type==='list_files'))
        desktopTools.set(tool,{name:'search'})
    }
    if (op.files.length>1) desktopTools.set(tool,{summary:op.files.map(f=>f.path).join('\n')})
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
  function append(rows: RecordLine[]) {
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
              addCompleted(op,message,!!origin)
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
          if (id && known.has(id)) {
            const tool=known.get(id)!.tool
            if (tool.name==='Bash' && (note?.status==='completed' || note?.status==='failed'))
              desktopTools.set(tool,{name:'background_command'})
            complete(id,note?.status==='failed',at,note?.result ?? note?.summary ?? raw,undefined,true)
          }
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
      let plan:Message['plan']
      const asks:NonNullable<Message['questions']>[]=[]
      for (const part of parts) {
        if (['tool_result', 'function_call_output', 'custom_tool_call_output'].includes(part.type)) {
          const output = part.output ?? part.content
          const id=part.tool_use_id ?? part.call_id
          const update=checklist.result(id,part.is_error,!!steps)
          if (update) {
            steps=meta.steps=update.steps
            plan={intro:update.intro,current:update.current}
            continue
          }
          const tool=calls.get(id)?.tool
          if (tool && Array.isArray(output)) for (const image of output) {
            if (image.type==='image') r.recordImage?.(tool,image)
          }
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
          if (bookkeeping(name)) {
            checklist.call(id,name,input)
            continue
          }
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
          if (name==='Bash' && input.run_in_background) desktopTools.set(tool,{name:'background_command',status:'running'})
          if (files.length>1) desktopTools.set(tool,{summary:files.map(f=>f.path).join('\n')})
          if (view?.hidden) {
            hidden.set(id,{tool,at})
            continue
          }
          ;(meta.tools ??= []).push(tool)
          const call={ tool, at, files, meta, wrapper, index: result.messages.length, slot: meta.tools!.length - 1 }
          calls.set(id,call)
          known.set(id,call)
          if (name === 'TodoWrite' || name === 'update_plan') {
            steps = meta.steps = planSteps(input.todos ?? input.plan ?? [])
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
      } else if (text || meta.thinking || meta.tools || meta.steps) {
        if (item.role === 'user' && !plan) continue
        last = { role: 'assistant', text, ...time, ...(plan && {plan}), ...(item.phase==='commentary' && {commentary:true}), ...(Object.keys(meta).length && { meta }) }
        if (claude && text &&
            parts.findLastIndex(p=>p.type==='text') < parts.findIndex(p=>p.type==='tool_use'))
          desktopCommentary.add(last)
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
  return Object.assign(append,{terminal:()=>terminal})
}

export function dispatch(tool: Pick<ExternalTool,'name'|'summary'>) {
  return /(?:^|__)agent_(start|run|review|batch)$/.test(tool.name) || /\bclef\s+(?:agent[_ -])?(?:start|run|review|batch)\b/.test(tool.summary)
}

function startFile(session:Detail['session']) {
  const detail:Detail={kind:'detail',session,messages:[],next:null}
  return {detail,append:appendDialogue(detail),ino:0,offset:0,size:0,modified:0,compressed:false,
    first:undefined as number|undefined,last:undefined as number|undefined,
    ordinal:0,firstOrdinal:0,missing:false,base:'',model:undefined as string|undefined,
    inherited:new Set<string>(),cleared:false,segmentStart:0,links:[] as RecordLine[],questions:new Set<string|null>(),rollback:[] as {message:Detail['messages'][number],tokens?:number}[],
    bytes:0,expires:undefined as NodeJS.Timeout|undefined}
}
type FileState=ReturnType<typeof startFile>

// Account for retained text (including the output side table), message objects,
// tool references and image locations. Raw JSON and base64 are not retained.
function dialogueBytes(detail:Detail) {
  let bytes=1024
  for(const m of detail.messages){
    bytes+=1024+Buffer.byteLength(m.text)+Buffer.byteLength(m.meta?.thinking ?? '')
    for(const tool of m.meta?.tools ?? [])bytes+=512+Buffer.byteLength(tool.summary)
    for(const file of m.meta?.files ?? [])bytes+=256+Buffer.byteLength(file.patch ?? '')
    for(const text of Object.values(m.outputs ?? {}))bytes+=Buffer.byteLength(text)
    for(const text of Object.values(phoneOutputs.get(m) ?? {}))bytes+=Buffer.byteLength(text)
    bytes+=(photos.get(m)?.length ?? 0)*512
  }
  return bytes
}

type ClaudePrefix = {path:string; forkPoint?:string}[]

export function dialogueCache() {
  const files=new Map<string,FileState>()
  const pending=new Map<string,Promise<Awaited<ReturnType<typeof read>>>>()
  // Keep the joined conversation once. A different fork reads its own prefix.
  let retained=0
  function drop(key:string) {
    const state=files.get(key)!
    clearTimeout(state.expires)
    retained-=state.bytes
    files.delete(key)
  }
  const states=new Map<string,{file:string,modified:number,state:string}>()
  async function externalState(id:string) {
    const known=states.get(id)
    if (!known) return
    if (known.state==='running' && Date.now()-known.modified>600000) return
    if ((await stat(known.file).catch(()=>undefined))?.mtimeMs===known.modified) return known.state
  }
  async function parse(state:FileState,path:string,file:string,ino:number,limit:number,agent:boolean,prior:ClaudePrefix) {
    const claude=state.detail.session.driver==='claude'
    const seen=new Set([path])
    let paths:Map<string,string>|undefined
    async function prefix(base:HistoryBase) {
      paths??=await rolloutSources(path)
      const previous=paths.get(base.thread_id)
      if(!previous || seen.has(previous)){state.missing=true;return}
      seen.add(previous)
      const source=rolloutFile(previous)
      if(!source){state.missing=true;return}
      try {
        const info=await stat(source)
        await segment(previous,source,info.ino,0,base.end_byte_offset,true)
      } catch {
        state.missing=true
      }
    }
    let changed=state.detail.messages.length
    async function segment(path:string,file:string,ino:number,start:number,end:number,cut:boolean,forkPoint?:string) {
      let atFork = false
      for await(const {line,position,size} of lines(file,start,end,cut,!claude)){
        if (atFork) break
        if(!line){
          state.offset=position+size
          state.ordinal++
          continue
        }
        const imagesInLine=!claude && size>1024*1024 && /"role":"user"|"type":"UserMessage"/.test(line.toString('latin1',0,1024))
          ? new Map<string,Buffer>() : undefined
        let r
        try {r=JSON.parse(imagesInLine ? promptJson(line,imagesInLine) : line.toString())}
        catch {
          if(cut)state.missing=true
          if(line.at(-1)!==10)break
          state.offset=position+line.length
          state.ordinal++
          continue
        }
        if(!claude && position===0 && r?.type==='session_meta'){
          const base:HistoryBase|undefined=r.payload.history_base
          if(!cut)state.firstOrdinal=Math.max(r.payload.subagent_history_start_ordinal ?? 0,agent ? base?.end_ordinal_exclusive ?? 0 : 0)
          if(base && base.end_ordinal_exclusive>state.firstOrdinal)await prefix(base)
          state.ordinal=base?.end_ordinal_exclusive ?? 0
          state.base+='/'+rolloutId(path)+'/'+(cut?end:'')
          state.offset=line.length
          state.ordinal++
          continue
        }
        state.offset=position+line.length
        if(state.ordinal++<state.firstOrdinal || !r || r.isSidechain && !agent)continue
        if(agent){
          const time=Date.parse(r.timestamp)
          if(time>=0){state.first??=time;state.last=time}
          if(r.payload?.model)state.model=r.payload.model
        }
        const {detail,questions,rollback}=state
        if (claude) {
          atFork = !!forkPoint && r.uuid === forkPoint
          if (!claudeMessage(r) && r.type !== 'system') continue
          if (state.inherited.has(r.uuid)) {
            state.cleared = false
            continue
          }
          if (state.cleared && claudeMessage(r)) {
            (detail.clearedAt ??= []).push(detail.messages.length)
            detail.tokens = undefined
            state.append = appendDialogue(detail)
            state.cleared = false
          }
          const ask = question(r)
          const link = { type: r.type, uuid: r.uuid, parentUuid: r.parentUuid, logicalParentUuid: r.logicalParentUuid,
            message: ask ? { role: 'user', content: 'q' } : undefined }
          state.links.push(link)
          if (ask && questions.has(r.parentUuid)) {
            const kept = claudeTimeline(state.links)
            const surviving = new Set(kept.map(l => l.messageIndex))
            detail.messages = detail.messages.filter((_, i) => i < state.segmentStart || surviving.has(i))
            let i = state.segmentStart
            for (const row of kept) if (row.messageIndex !== undefined) row.messageIndex = i++
            state.links = kept
            state.append = appendDialogue(detail)
            changed = 0
          }
          if (ask) questions.add(r.parentUuid)
        } else if (r.type === 'event_msg' && r.payload.type === 'thread_rolled_back') {
          let count=r.payload.num_turns
          while (count && rollback.length) {
            const {message,tokens}=rollback.pop()!
            const index=detail.messages.lastIndexOf(message)
            if (index>=0) { detail.messages.length=index; detail.tokens=tokens; count-- }
          }
          state.append = appendDialogue(detail)
          state.append([])
          changed = 0
          continue
        }
        const before = detail.messages.length
        if (claude && r.type==='user') r.recordImage=toolImageSource(line,file,ino,position)
        changed = Math.min(changed, state.append([r]))
        if (detail.messages.length > before || r.photoMessage || r.userMessage) {
          const message=r.photoMessage ?? r.userMessage ?? detail.messages[before]
          if (r.photoMessage && message.human) changed=Math.min(changed,detail.messages.indexOf(message))
          const content=claude?r.message?.content:r.payload?.content ?? r.payload?.item?.content
          if(message.role==='user' && Array.isArray(content)){
            const images:ExternalImage[]=[]
            if(imagesInLine)await setImmediate()
            let from=0
            for(const part of content){
              const photo=imageData(part)
              if(!photo || !/^image\/(png|jpe?g|webp|gif|heic)$/i.test(photo.mime))continue
              const bytes=imagesInLine?.get(photo.data)
              const at=bytes ? bytes.byteOffset-line.byteOffset : line.indexOf(photo.data,from)
              if(at<0)continue
              from=at+(bytes?.length ?? photo.data.length)
              const length=bytes ? bytes.length/4*3-Number(bytes.at(-1)===61)-Number(bytes.at(-2)===61) : Buffer.byteLength(photo.data,'base64')
              const ext=photo.mime.split('/')[1]
              const id=createHash('sha256').update(bytes ?? photo.data).digest('hex')
              const image={name:'图片.'+ext,file:id+'.'+ext}
              photoSource.set(image,source(path,ino,position+at,length,id,!claude))
              if (claude) {
                const ranges = desktopImages.get(message) ?? []
                ranges.push({name:image.name,file:JSON.stringify([path,ino,position+at,photo.data.length])})
                desktopImages.set(message,ranges)
              }
              images.push(image)
            }
            if(images.length)photos.set(message,images)
          }
          if (claude) state.links.at(-1)!.messageIndex = before
          else if (!r.photoMessage && !message.steer && message.role === 'user' && !parseSystemNotification(message.text)) rollback.push({message,tokens:detail.tokens})
        }
      }
    }
    // Parse the immutable prefix once, through the same tool/usage accumulator.
    // A copied UUID at the beginning of the next file cancels a possible clear.
    if (!state.detail.revision && prior.length) {
      state.base = JSON.stringify(prior)
      for (const part of prior) {
        const info = await stat(part.path)
        await segment(part.path,part.path,info.ino,0,info.size,false,part.forkPoint)
        for (const link of state.links) if (link.uuid) state.inherited.add(link.uuid)
        state.links = []
        state.questions.clear()
        state.segmentStart = state.detail.messages.length
        state.offset = 0
        state.cleared = !part.forkPoint
      }
    }
    await segment(path,file,ino,state.offset,limit,false)
    return changed
  }

  async function read(key:string,path:string,session:Detail['session'],agent:boolean,prior:ClaudePrefix) {
    const codex=session.driver==='codex'
    const file=codex?rolloutFile(path)!:path
    const compressed=file.endsWith('.zst')
    const info=await stat(file)
    let state=files.get(key)
    if(state)drop(key)
    const switched=state && state.compressed!==compressed
    if(!state || (!switched && (state.ino!==info.ino || info.size<state.size ||
      info.mtimeMs!==state.modified && (compressed || info.size===state.size))) || !compressed && info.size<state.offset)
      state=startFile(session)
    const previous=state.detail.revision
    let changed=state.detail.messages.length
    if(compressed ? !previous || switched : info.size>state.offset){
      changed=await parse(state,path,file,info.ino,compressed?Infinity:info.size,agent,prior)
      if(codex)state.bytes=dialogueBytes(state.detail)
      if(!switched || !compressed || state.offset!==state.size)state.detail.revision=createHash('sha256').update([state.base,state.missing,info.ino,info.size,info.mtimeMs].join('/')).digest('hex')
    }
    Object.assign(state,{ino:info.ino,size:info.size,modified:info.mtimeMs,compressed})
    const detail=state.detail
    const end=detail.messages.at(-1)
    const status=detail.live?.active ? (detail.live.tools?.length || session.writer || end?.meta?.thinking ? 'running' : undefined) :
      end?.state==='completed' ? 'succeeded' : end?.state
    if (status) states.set(session.nativeId,{file,modified:info.mtimeMs,state:status})
    else states.delete(session.nativeId)
    files.set(key,state)
    state.expires=setTimeout(()=>drop(key),codex?600000:15000).unref()
    retained+=state.bytes
    // Allow 2x the estimated payload for the parser's maps and JS allocations.
    // Keep the most recently opened thread even if it alone exceeds the budget.
    while(files.size>1 && retained*2>240*1024*1024)drop(files.keys().next().value!)
    const terminal=state.append.terminal()
    if(state.missing){
      const notice:Detail['messages'][number]={role:'assistant',text:missingHistory,commentary:true}
      return {detail:{...detail,messages:[notice,...detail.messages]},previous,changed:changed+1,model:state.model,first:state.first,last:state.last,terminal}
    }
    return {detail,previous,changed,model:state.model,first:state.first,last:state.last,terminal}
  }
  function shared(path:string,session:Detail['session'],agent=false,prior:ClaudePrefix=[]) {
    const key=(agent?'agent/':'')+path+(prior.length ? JSON.stringify(prior) : '')
    let job=pending.get(key)
    if(!job){
      job=read(key,path,session,agent,prior).finally(()=>pending.delete(key))
      pending.set(key,job)
    }
    return job
  }
  return Object.assign(shared,{externalState})
}
