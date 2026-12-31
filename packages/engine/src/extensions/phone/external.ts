import { parseSystemNotification } from '@clef/contracts'
import { missingHistory } from '@clef/provider-admin/turns'
import { deliveredPaths, turnPage } from './turns.ts'
import { checkoutBranch } from './repository.ts'
import { clip } from '../../projections/operation.ts'
import { randomUUID } from 'node:crypto'
import type { NativeHistorySession, ExternalImage, PhoneExternal, PhoneFrame, ProviderAdminCommand } from '@clef/contracts'
import type { openLedger } from '../../ledger.ts'

function files(list:NonNullable<PhoneExternal['files']>) {
  return list.slice(0,80).map(f=>({...f,path:clip(f.path,1024),patch:f.patch && clip(f.patch,4096)}))
}

type Request = Extract<PhoneFrame, { type: 'phone.history' }>
type Target = NativeHistorySession & { revision?:string }
type Ledger = Awaited<ReturnType<typeof openLedger>>

// Never accept a driver, path or run identifier from the phone. A ticket only covers
// the exact external master and history revision just displayed on this connection.
export function externalReader(ledger: Ledger, allowed: (id: string) => string | undefined,
  control: () => boolean, send: (frame: PhoneExternal|Extract<PhoneFrame,{type:'phone.result'}>) => void, modern = () => false,
  remember?: (session:string,cwd:string,images:ExternalImage[],driver:NativeHistorySession['driver'],storage?:string,paths?:Map<string,string>)=>void, rounds=()=>false, checklists=()=>false, branches=()=>false, linked: (id:string)=>boolean=()=>true, deliveries=()=>false) {
  const tickets = new Map<string, { id: string; expires: number; expected: Target }>()
  const query = async (command: ProviderAdminCommand, verify?: (target: Target) => boolean) =>
    (await ledger.admin.request({ type: 'provider.admin', requestId: randomUUID(), command }, verify)).result
  const sources=new Map<string,NativeHistorySession['driver']>()
  async function resolve(id: string,original:boolean,known?:NativeHistorySession['driver'],fresh=false):Promise<Target> {
    const source = allowed(id)
    if (!source) throw Error()
    const drivers=known?[known]:['codex','claude','agy','gemini'] as const
    const hits = await Promise.all(drivers.map(async driver => {
      const result = await query({ kind: 'detail', driver, nativeId: id, limit: 0, ...(fresh && driver==='codex' && {dialogue:true}), ...(original && {dialogue:false}) })
      if (result.kind === 'error' && result.code === 'unknown-native-session') return
      if (result.kind !== 'detail' || result.session.nativeId !== id || result.session.driver !== driver) throw Error()
      return { ...result.session, revision:result.revision }
    }))
    const list = hits.filter(s=>s!==undefined)
    if(!list.length && known)return resolve(id,original)
    const current = list[0]
    if (list.length !== 1 || !current || (source === 'Antigravity' && current.driver !== 'agy') || (source === 'Codex' && current.driver !== 'codex') ||
      (source === 'Gemini CLI' && current.driver !== 'gemini') || (source === 'Claude Code' && current.driver !== 'claude')) throw Error()
    sources.set(id,current.driver)
    return current
  }
  return async ({ session, request, submit, offset, recent, revision, turnOffset, processTurn, before, fullTurn }: Request) => {
    const byTurn = rounds() && offset==null
    offset ??= 0
    const result: PhoneExternal = { type: 'phone.external', request, session, messages: [], next: null, state: 'error' }
    try {
      const ticket = tickets.get(session)
      if (submit) {
        tickets.delete(session)
        if (!linked(session) || !control() || !ticket || ticket.id !== submit.ticket || ticket.expires < Date.now()) throw Error()
      }
      const source = allowed(session)
      const original=request.startsWith('process/text/original/')
      const current = await resolve(session,original,submit ? undefined : sources.get(session),!!submit)
      const { driver, writer } = current
      if (submit) {
        const expected = ticket!.expected
        if (driver === 'agy' || current.loadSession === false || writer || expected.driver !== driver || expected.revision !== current.revision || expected.cwd !== current.cwd || expected.updatedAt !== current.updatedAt ||
          !control() || !allowed(session)) throw Error()
        const response = await query({ kind: 'takeover', driver, nativeId: session, prompt: submit.prompt,
          runId: 'clef-external/' + encodeURIComponent(session) + '/' + randomUUID() }, target =>
            control() && linked(session) && !!source && allowed(session) === source && ticket!.expires > Date.now() && target.driver === expected.driver &&
            (expected.revision ? target.revision === expected.revision : target.nativeId === session) && target.cwd === expected.cwd && target.updatedAt === expected.updatedAt)
        if (response.kind !== 'takeover' || response.receipt.type !== 'receipt' || response.receipt.result.status !== 'accepted') throw Error()
        result.state = 'running'
        result.sent = true
      } else {
        const process=byTurn && request.startsWith('process/')
        const prefix = (process ? 'process/' : '') + (driver === 'agy' && byTurn ? 'agy2/' : '') +
          (current.revision ? current.revision + '/' : '')
        const version = prefix + current.updatedAt
        const same = fullTurn==null && processTurn==null && !turnOffset && (recent || byTurn) && !offset && (revision === version ||
          (driver === 'agy' && revision === version + '/active' && (!!current.revision || Date.now() - current.updatedAt <= 600000)))
        const page: Awaited<ReturnType<typeof query>> = same ? {kind:'detail',session:current,messages:[],next:null} as const :
          byTurn ? await ledger.admin.turnHistory(current,original,turnOffset,processTurn ?? fullTurn) :
          recent ? await ledger.admin.recentHistory(current,offset,modern()) :
            await query({ kind: 'detail', driver, nativeId: session, offset, limit: 64 })
        if ((recent || byTurn) && page.kind === 'detail') {
          result.revision = same ? revision : prefix + page.session.updatedAt + (driver!=='codex' && page.live?.active ? '/active' : '')
          result.unchanged = !!same
        }
        if (page.kind !== 'detail' || page.session.nativeId !== session || page.session.driver !== driver || !allowed(session)) throw Error()
        const storage=driver==='agy' && !same && remember ? ledger.admin.agyDirectory(page.priorIds?.[1] ?? session) : undefined
        const rememberFiles=(images:ExternalImage[])=>storage ? remember?.(session,current.cwd,images,driver,storage)
          : remember?.(session,current.cwd,images,driver)
        if(fullTurn!=null){
          if(!byTurn || !revision || result.revision!==revision)throw Error()
          const part=await ledger.admin.turnText(page,fullTurn,before ?? 0)
          if(!allowed(session))throw Error()
          return send({...result,state:'readonly',driver,messages:[{role:'assistant',text:part.text}],next:part.next})
        }
        if (branches() && !offset && !turnOffset && processTurn == null) result.branch = await checkoutBranch(current.cwd)
        if (modern()) {
          result.copyAt = page.copyAt
          if (!byTurn) rememberFiles(page.messages.flatMap(m=>m.meta?.images ?? []))
        }
        result.driver = driver
        result.state = !linked(session) || driver === 'agy' || current.loadSession === false || page.session.loadSession === false || current.cwd === 'unresolved' ? 'readonly' : writer || page.session.writer ? 'busy' : !control() ? 'readonly' : 'available'
        if(driver==='codex' && writer==='unknown' && !current.ownership)result.error='正在检查占用状态'
        if (result.state === 'available') {
          result.ticket = ticket && ticket.expires > Date.now() + 30000 &&
            ticket.expected.updatedAt === page.session.updatedAt && ticket.expected.cwd === page.session.cwd &&
            ticket.expected.revision === current.revision && ticket.expected.driver === driver ? ticket.id : randomUUID()
          tickets.set(session, { id: result.ticket, expires: Date.now() + 120000, expected: {...page.session,revision:current.revision} })
        } else tickets.delete(session)
        if (byTurn) {
          if (!same) {
            if (driver==='codex' && current.loadSession===false && page.messages[0]?.text===missingHistory)
              result.error='缺少更早的会话记录，仅可查看'
            const {extra,...batch}=await turnPage(page,turnOffset,processTurn,before,process ? rememberFiles : undefined,checklists(),deliveries(),request.startsWith('process/text/'))
            const fork=driver==='agy' && page.priorIds?.[0]===session && !!page.priorIds[1]
            if (extra || process && fork) {
              const data=JSON.stringify({...extra,...(fork && {fork})})
              for (let i=0;i<data.length;i+=24000)
                send({type:'phone.result',request,data:data.slice(i,i+24000),more:i+24000<data.length})
            }
            Object.assign(result,batch)
            const images=batch.turns.flatMap(t=>[...t.images ?? [],...t.process.flatMap(p=>p.kind==='steer'?p.images ?? []:[])])
            const paths=deliveredPaths(batch.turns,current.cwd)
            if(paths.size)remember?.(session,current.cwd,images,driver,storage,paths)
            else rememberFiles(images)
            if (page.live) result.live={active:page.live.active,startedAt:page.live.startedAt,phase:page.live.phase,focus:page.live.focus && clip(page.live.focus,800)}
          }
          return send(result)
        }
        result.next = page.next
        if (page.live) result.live = modern() ? {...page.live,focus:page.live.focus && clip(page.live.focus,800),
          tools:page.live.tools?.slice(-80).map(t=>({...t,name:clip(t.name,128),summary:clip(t.summary,800)}))} : page.live
        if (page.files) result.files = modern() ? files(page.files) : page.files
        if (modern() && page.files && page.files.length>80) result.fileCount=page.files.length
        let remaining=64*1024, bytes=0, sentSteps=false
        for (let i=page.messages.length-1;i>=0;i--) {
          const { role, text, outputs }=page.messages[i]
          let {meta}=page.messages[i]
          if (role==='user' && !page.messages[i].steer && !parseSystemNotification(text)) sentSteps=false
          if (meta?.steps) {
            if (sentSteps) meta={...meta,steps:undefined}
            sentSteps=true
          }
          if (role === 'tool' || (!text.trim() && !meta?.tools?.length && !meta?.steps?.length && !meta?.thinking && !(role === 'user' && meta?.images?.length))) continue
          // Installed phones only understand the original three tool states.
          const tools = meta?.tools?.map(tool => ({ ...tool, status: tool.status === 'stopped' ? 'failed' as const : tool.status }))
          if (modern()) {
            const tails:Record<string,string>={}
            for(const [id,s] of Object.entries(outputs??{}).reverse()){
              if(!remaining)break
              if(Number(id)>=80)continue
              const tail=clip(s.slice(-2048).trimEnd().split('\n').slice(-6).join('\n'),960)
              const size=Buffer.byteLength(JSON.stringify([id,tail]))+1
              if(size>remaining){remaining=0;break}
              tails[id]=tail
              remaining-=size
            }
            const message:PhoneExternal['messages'][number]={role,text:clip(text,256*1024),
              ...(rounds() && page.messages[i].steer && {steer:true}),
              ...(Object.keys(tails).length && {outputs:tails}),
              ...(meta?.files && meta.files.length>80 && {fileCount:meta.files.length}),meta:meta && {...meta,
              files:meta.files && files(meta.files),thinking:meta.thinking && clip(meta.thinking,4096),
              steps:meta.steps?.slice(0,80).map(s=>({...s,title:clip(s.title,512)})),
              tools:tools?.slice(0,80).map(t=>({...t,name:clip(t.name,128),summary:clip(t.summary,800)}))}}
            bytes+=Buffer.byteLength(JSON.stringify(message))+1
            if(bytes>1024*1024 && result.messages.length){
              result.next=(page.next??0)+i+1
              break
            }
            result.messages.push(message)
          } else result.messages.push({ role, text, ...(meta && { meta: { ...meta, tools } }) })
        }
        result.messages.reverse()
      }
    } catch {
      result.state = 'error'
      result.error = submit ? '未确认发送，已保留草稿。请检查占用状态。' : '无法确认原会话来源或占用状态，可查看所属子会话。'
    }
    send(result)
  }
}
