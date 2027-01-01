import { basename, dirname } from 'node:path'
import { photoSource, type InlinePhoto } from '@clef/provider-admin'
import { deliveredPaths, turnPage } from './turns.ts'
import { filePatch } from '../../checkpoints/index.ts'
import { clip } from '../../projections/operation.ts'
import { projectPath } from '../../files/project.ts'
import { deliveredFile, readable, sourceWindow } from '../../files/preview.ts'
import type { activity } from './activity.ts'
import { temporary } from '../../projects/index.ts'
import { history, type SessionData, type TurnData } from '../../session-features/state.ts'
import { settings, owner } from '../../provider-env/settings.ts'
import { modelInsights, phoneQuota } from '../index.ts'
import { Driver, PHONE_GIT_VERSION, PHONE_SERVICES_VERSION } from '@clef/contracts'
import { targets } from '../../delete.ts'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { stat, readFile, opendir } from 'node:fs/promises'
import { extname } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { taskLabel, readLabel } from '@clef/wire'
import type { Command, LocalCatalog, PhoneAction, PhoneFrame, PairedDevice, PhoneSummary } from '@clef/contracts'
import type { openLedger } from '../../ledger.ts'
import { actor } from '../../decisions/wire.ts'
import { serviceAction, type ServiceSync } from './models.ts'
import { phoneGit } from './git.ts'
import { launcher } from './tasks.ts'

type Ledger = Awaited<ReturnType<typeof openLedger>>
type Row = PhoneSummary['sessions'][number]
type Input = Extract<PhoneFrame,{ type:'phone.action' }>

// Remote controls accept logical session IDs only. Derive paths, parentage, run
// and dependency IDs from the current ledger and locally published catalog.
export function mobileActions(ledger: Ledger, device: PairedDevice, online: () => boolean,
    sessions: Map<string, Row>, catalog: () => LocalCatalog, send: (value: PhoneFrame) => void, directory:string,
    publishProfiles?: (routeId:string,profiles:LocalCatalog['profiles'],previous?:string)=>void,
    preview?: {media:ReturnType<typeof activity>,root(id:string): {cwd:string,driver?:string,storage?:string,paths:Map<string,string>,images:Map<string,InlinePhoto|undefined>}|undefined}, rounds=()=>false, checklists=()=>false, deliveries=()=>false, services?:ServiceSync,
    branchChanged?: (session:string, branch:string)=>void) {
  const childPaths=new Map<string,Map<string,string>>()
  const childPhotos=new Map<string,Map<string,InlinePhoto>>()
  const by = actor('mobile',device.deviceId)
  const live = () => online() && device.status === 'active'
  const guard = () => {
    if (!live() || device.access !== 'control') throw Error('当前设备仅可查看')
  }
  async function execute(a: PhoneAction, request: string, version: number) {
    if(a.kind==='saveService'||a.kind==='deleteService'||a.kind==='pullServiceKey'||a.kind==='pushServiceKey'){
      if(!services)throw Error('电脑未启用模型服务同步')
      return ledger.serial(()=>serviceAction(a,{read:()=>settings(directory),save:ledger.admin.saveSettings},services,guard))
    }
    if(a.kind==='quota'){
      const published=catalog().routes?.find(r=>r.id===a.routeId)
      if(!live() || !published)return []
      const model=a.model ?? published.defaultModel
      const runner=owner(settings(directory),a.routeId)
      if(runner?.bindings?.length){
        const binding=runner.bindings.find(b=>b.serviceId===a.serviceId)
        if(!binding || !model || !published.models?.some(m=>m.serviceId===a.serviceId && m.id===model))return []
        return phoneQuota(directory,binding.routeId,model,published.driver,version>=PHONE_SERVICES_VERSION)
      }
      if(a.serviceId || runner && runner.id!==a.routeId)return []
      return phoneQuota(directory,a.routeId,model,published.driver,version>=PHONE_SERVICES_VERSION)
    }
    if(a.kind==='modelInsights'){
      if(!live())return {}
      return modelInsights(directory, live)
    }
    if(a.kind==='profile') return ledger.serial(async () => {
      guard()
      if(!publishProfiles)throw Error('电脑未启用配置管理')
      const routeId=a.routeId
      const route=catalog().routes?.find(r=>r.id===routeId)
      if(!route)throw Error('执行端不可用')
      const config=settings(directory)
      const native=Driver.options.find(k=>k===routeId)
      const base=native ? ((config.providers??={})[native]??={}) : owner(config,routeId)
      if(!base||base.enabled===false)throw Error('执行端已停用')
      const profiles = base.modelProfiles ??= []
      const old=profiles.find(p=>(p.alias||p.id)===a.previous)
      if(a.previous&&(!old||old.id==='default'||!catalog().profiles.some(p=>p.routeId===routeId&&p.profile===a.previous)))
        throw Error('默认配置或未发布的配置不能修改')
      const alias=a.alias?.trim()
      if(!a.alias&&old)profiles.splice(profiles.indexOf(old),1)
      else {
        const normal=(s:string)=>s.replaceAll(/\s/g,'').toLowerCase()
        if(!alias||/[「」\r\n]/.test(alias)||['default','普通聊天','默认'].includes(normal(alias))||
          profiles.some(p=>p!==old&&[p.alias||'',p.id].some(k=>normal(k)===normal(alias))))throw Error('请使用有效且不重复的别名')
        const model=route.models?.find(m=>m.serviceId===a.serviceId&&m.id===a.model)
        if(!model||a.effort&&!model.efforts.includes(a.effort)||a.fast&&!model.fast)throw Error('请刷新并选择可用的模型与档位')
        const next={...old,id:old?.id||randomUUID(),alias,model:model.id,serviceId:model.serviceId,effort:a.effort,fast:!!a.fast}
        if(old)Object.assign(old,next)
        else profiles.push(next)
      }
      ledger.admin.saveSettings(config)
      const changed = profiles.find(p=>alias && p.alias===alias)
      publishProfiles(routeId,changed ? [{routeId,profile:alias,serviceId:changed.serviceId,model:changed.model,
        effort:changed.effort,fast:changed.fast,permissionMode:changed.permissionMode}] : [],a.previous)
      for (const notify of ledger.settingsListeners) notify()
      return {alias}
    })
    const sessionId = a.session
    if (a.kind==='delete' || a.kind==='rename') return ledger.serial(async()=>{
      guard()
      const ids = targets(ledger.desktopState(),a.session,!!a.external,ledger.aliases)
      if (a.external && a.kind==='rename') {
        if (!ids.size) throw Error('主会话已失效')
        ledger.prefs.apply({chats:{[a.session]:{name:a.title}}},false)
        return {}
      }
      const result = await ledger.command({type:'command',operationId:request,body:a.kind==='delete' ?
        {kind:'deleteSession',sessionId:a.session,external:a.external} :
        {kind:'nameSession',sessionId:a.session,title:a.title}},by)
      if (result.type!=='receipt'||result.result.status!=='accepted')
        throw Error(result.type==='receipt'&&result.result.status==='rejected'?result.result.reason:'操作失败')
      return a.kind==='delete'?{deleted:[a.session,...ids]}:{}
    })
    if (a.kind==='gitStatus' || a.kind==='gitSwitch' || a.kind==='gitCreateBranch' || a.kind==='gitPull' ||
        a.kind==='gitPush' || a.kind==='gitMerge' || a.kind==='gitDeleteBranch') {
      if (version < PHONE_GIT_VERSION) throw Error('请升级电脑端后管理 Git 分支')
      return phoneGit(ledger, a, () => sessions.has(a.session), () => preview?.root(a.session)?.cwd,
        device.access === 'control', guard, branchChanged)
    }
    const row = sessionId && sessions.get(sessionId)
    if (a.kind==='paths' || a.kind==='preview') {
      const external=preview?.root(a.session)
      const small=request.startsWith('picture/')
      const state=ledger.desktopState()
      const turn=row ? state.turns[state.attempts[row.attempt]?.currentTurnId] : undefined
      const root=external?.cwd==='unresolved' ? external.storage : external?.cwd ?? turn?.workspaceId
      if (a.kind==='preview' && a.uploaded) {
        const inline=external?.images.get(a.path) ?? (row && childPhotos.get(a.session)?.get(a.path))
        if(inline)return {asset:await preview!.media.embedded(a.path,inline,small)}
      }
      const sent=a.kind==='preview' && (external?.paths.get(a.path) ?? (row && childPaths.get(a.session)?.get(a.path)))
      if (!sent && (!root || root==='unresolved')) throw Error('无法读取会话目录')
      async function sessionFile(path:string,uploaded=false) {
        const base=uploaded ? await projectPath(external?.storage ?? root!,'.user_uploaded') : root!
        try { return {base,target:await readable(base,path)} }
        catch (error) {
          if(uploaded || !external?.storage || external.storage===base)throw error
          return {base:external.storage,target:await readable(external.storage,path)}
        }
      }
      if (a.kind==='paths') {
        const paths:string[]=[]
        let bytes=0
        for(const path of a.paths) if(await sessionFile(path).catch(()=>false)){
          bytes+=Buffer.byteLength(JSON.stringify(path))+1
          if(bytes>32768)break
          paths.push(path)
        }
        return {paths}
      }
      const uploaded=a.uploaded && external?.images.has(a.path)
      if(!sent && a.uploaded && !uploaded)throw Error('图片不可用')
      const {base,target}=sent ? {base:dirname(sent),target:await deliveredFile(sent)} : await sessionFile(a.path,uploaded)
      if (/\.(png|jpe?g|gif|webp|heic|pdf|docx?|xlsx?|pptx?)$/i.test(target)) {
        const asset=await preview!.media.preview(base,target,small)
        if(!asset)throw Error('无法预览此文件')
        return {asset}
      }
      return sourceWindow(target,a.line)
    }
    if (a.kind === 'subagents') {
      const sessionId=a.session
      const external=preview?.root(sessionId)
      const driver=external?.driver
      if(!external && (!row || row.continuation))throw Error('该会话不可用，请返回主会话')
      const byTurn=rounds() && a.offset==null
      const process=byTurn && a.agent && request.startsWith('process/')
      const result = driver==='claude'||driver==='codex'||driver==='agy'
        ? await ledger.admin.externalAgents(driver,external?.storage ? basename(external.storage) : sessionId,a.agent) : process ? await ledger.admin.subagentTurns(sessionId,a.agent!,request)
        : (await ledger.admin.request({type:'provider.admin', requestId:request,
          command:{kind:'subagents',sessionId,watch:a.agent?[{nativeId:a.agent,...(byTurn?{turns:true}:{offset:a.offset??0,limit:32})}]:[]}})).result
      if (result.kind!=='subagents') return {agents:[]}
      const detail = result.updates[0]?.detail
      const cwd=detail?.session.cwd
      if(detail && external)detail.session={...detail.session,cwd:external.cwd}
      const agents = []
      let bytes=0
      for (const agent of result.agents) {
        bytes+=Buffer.byteLength(JSON.stringify(agent))
        if(bytes>128*1024)break
        agents.push(agent)
      }
      if (byTurn && detail) {
        const {extra,...page}=await turnPage(detail,a.turnOffset,a.processTurn,a.before,process ? images=>{
          const files=external?.images ?? childPhotos.get(sessionId) ?? new Map<string,InlinePhoto>()
          for (const image of images) files.set(image.file,photoSource.get(image)!)
          if(!external)childPhotos.set(sessionId,files as Map<string,InlinePhoto>)
        } : undefined,checklists(),deliveries(),request.startsWith('process/text/'))
        const paths=deliveredPaths(page.turns,cwd!)
        if(paths.size){
          const files=external?.paths ?? childPaths.get(sessionId) ?? new Map<string,string>()
          paths.forEach((target,path)=>files.set(path,target))
          if(!external)childPaths.set(sessionId,files)
        }
        return {rootId:result.rootId,agents,revision:result.updates[0].revision,...page,...extra}
      }
      return {rootId:result.rootId,agents,next:detail?.next,messages:detail?.messages.map(m=>({
        role:m.role,text:clip(m.text,32768),...(rounds() && m.steer && {steer:true}),tools:m.meta?.tools?.slice(-40).map(t=>({...t,summary:clip(t.summary,512)})),
      }))}
    }
    if(a.kind==='diff' && a.path && preview?.root(a.session)?.driver==='codex'){
      const {files}=await ledger.admin.codexChanges(a.session,Number(a.turn))
      return {diff:files?.find(f=>f.path===a.path)?.patch}
    }
    if (sessionId && (!row || row.continuation)) throw Error('该会话不可用，请返回主会话')
    if (a.kind==='files') {
      guard()
      const root=row ? ledger.desktopState().tasks[ledger.desktopState().attempts[row.attempt]?.taskId]?.workspaceId :
        catalog().projects.find(p=>p.id===a.project)?.path
      if (!root) throw Error('请先选择电脑上的项目')
      const hits:{path:string}[]=[]
      const query=a.text.trim().toLowerCase()
      let skip=a.offset??0
      let remaining=12000
      async function visit(folder:string, depth=0):Promise<void>{
        if(depth>16 || remaining<=0)return
        try {
          for await(const entry of await opendir(join(root!,folder))){
            if(--remaining<0 || !live() || device.access!=='control' || hits.length>30)break
            if(entry.isSymbolicLink()||['.git','.clef','node_modules','dist','build','target','.next','.cache','coverage','out','Pods'].includes(entry.name))continue
            const path=join(folder,entry.name)
            if(entry.isDirectory())await visit(path,depth+1)
            else if(entry.isFile()&&path.toLowerCase().includes(query)&&skip--<=0)hits.push({path})
          }
        } catch { /* A folder may be inaccessible or removed during traversal. */ }
      }
      await visit('')
      guard()
      return {hits:hits.slice(0,30),more:hits.length>30}
    }
    if (a.kind === 'search') {
      const params = {text: a.text, offset:a.offset, limit:30}
      const data = await ledger.files.handle({type:'files.query',requestId:request,
        query:{kind:'search',sessionId,...params}}, by)
      if (data?.type !== 'files.page' || data.result.kind !== 'search') throw Error('无法搜索该范围')
      return data.result
    }
    if (!row || !sessionId) throw Error('会话已失效')
    const state = ledger.desktopState()
    const attempt = state.attempts[row.attempt]
    const task = attempt && state.tasks[attempt.taskId]
    if (!attempt || !task) throw Error('任务已更新，请重新打开')
    if ('turn' in a && (state.turns[a.turn]?.sessionId !== sessionId || (state.turns[a.turn] as TurnData).hidden)) throw Error('该轮次不属于本会话')
    if (a.kind === 'diff' && a.path) {
      const patch = await filePatch(state,state.turns[a.turn] as TurnData,a.path,a.merge)
      return {diff:patch && clip(patch,128*1024),more:!!patch && Buffer.byteLength(patch)>128*1024}
    }
    if (a.kind === 'diff') return {diff: await ledger.item('diff/' + a.turn) || '暂无可显示的差异'}
    if (a.kind === 'queueDraft') {
      guard()
      const turn = state.turns[attempt.currentTurnId]
      const message = turn.status === 'queued' && turn.turnId === a.messageId ? {prompt:turn.input ?? ''} :
        (state.sessions[sessionId] as SessionData).messages?.find(m => m.messageId === a.messageId)
      if (!message) throw Error('消息已不在队列中')
      return { text: message.prompt.replace(/^(?:照片附件|附件) · .*$/gm, '').trim(),
        count: (await ledger.attachmentRefs(a.messageId)).length }
    }
    if (a.kind === 'info') {
      const usage = (await ledger.admin.request({type:'provider.admin',requestId:request,
        command:{kind:'usage',attemptId:row.attempt}})).result
      const turns = history(state, sessionId)
      return {turns:turns.map(t=>({turnId:t.turnId, status:t.status, checkpoint:t.checkpoint,
        restored:!!t.restored, fileCount:t.changes?.files.length ?? 0,
        canUndo:t.workspaceId===task.workspaceId && t.checkpoint==='committed' && !!t.changes && !t.restored,
        input:t.input, result:t.outcome?.summary?.slice(0,4000), at:t.startedAt})),
        totals:usage.kind==='usage'?usage.totals:undefined,
        context:usage.kind==='usage'?usage.turns.find(t=>t.turnId===attempt.currentTurnId):undefined}
    }
    guard()
    if (a.kind === 'mergeBatch') {
      const ids = new Set(a.items.map(i=>i.decision.attemptId))
      if (ids.size !== a.items.length || a.items.some(i=>{
        const member=state.attempts[i.decision.attemptId]
        return !member || state.tasks[member.taskId]?.runId!==task.runId
      })) throw Error('请选择本次运行中不重复的任务')
      const queue=a.items.slice()
      let done=0
      while(queue.length) {
        const index=queue.findIndex(i=>{
          const attempt=state.attempts[i.decision.attemptId]
          const member=attempt && state.tasks[attempt.taskId]
          return member && member.runId===task.runId && !member.dependsOn.some(d=>ids.has(state.tasks[d]?.currentAttemptId))
        })
        if(index<0) throw Error('请先检查任务依赖。已合并 '+done+' 项')
        const {decision,preview}=queue.splice(index,1)[0]
        const receipt=await ledger.serial(async()=>{
          guard()
          const latest=ledger.desktopState()
          const member=latest.attempts[decision.attemptId]
          if(latest.sessions[sessionId]?.attemptId!==row.attempt || !member ||
            latest.tasks[member.taskId]?.currentAttemptId!==decision.attemptId) throw Error('任务已更新，请重新审阅')
          return ledger.command({type:'command',operationId:request+'/'+decision.attemptId,body:{kind:'merge',decision,preview}},by)
        })
        if(receipt.type!=='receipt'||receipt.result.status!=='accepted') throw Error('合并预览已变化或存在冲突，已合并 '+done+' 项。同仓目标分支可能已推进，请重新审阅剩余分支')
        const page=await ledger.query({type:'agent.query',requestId:request,query:{kind:'worktree',decision}})
        if(page.state!=='merged') throw Error('已合并 '+done+' 项，后续暂停，请核对分支状态')
        done++
        ids.delete(decision.attemptId)
      }
      return {done}
    }
    if (a.kind === 'export') {
      const res = await ledger.files.handle({type:'command',operationId:request,body:{
        kind:'session.export',format:a.format,sessionId,includeTools:true,includeAttachments:false}},by)
      if (res?.type!=='receipt'||res.result.status!=='accepted'||!res.result.ref) throw Error('无法导出会话')
      const file = res.result.ref
      if ((await stat(file)).size>4*1024*1024) throw Error('导出超过 4 MB，文件已保存在电脑的 Clef 导出目录')
      return {text:await readFile(file,'utf8'),extension:extname(file)}
    }
    const result = await ledger.serial(async () => {
      guard()
      const current = ledger.desktopState()
      if (current.sessions[sessionId]?.attemptId !== row.attempt || ('attempt' in a && a.attempt!==row.attempt))
        throw Error('任务已更新，请重新打开')
      if ('turn' in a && (current.turns[a.turn]?.sessionId !== sessionId || (current.turns[a.turn] as TurnData).hidden))
        throw Error('该轮次已失效')
      let body: Command['body']
      let issuer = by
      switch (a.kind) {
        case 'delegate': {
          if (row.closed || current.sessions[sessionId].status !== 'open') throw Error('主会话已关闭')
          const ids = a.jobs.map(() => randomUUID())
          const project = task.worktree?.project ?? task.workspaceId
          if (!project || !temporary(directory, project) && !catalog().projects.some(p=>p.path===project))
            throw Error('请在电脑上先将该项目加入手机可用项目')
          const tasks = a.jobs.map((j,i) => {
            const preset = catalog().profiles.find(p=>p.routeId===j.routeId && p.profile===j.profile)
            if (!preset || !j.prompt.trim() || j.after.some(n=>n>=i)) throw Error('请检查执行端、内容及依赖顺序')
            return {taskId:ids[i], parentAttemptId:row.attempt, projectId:project,
              isolation:temporary(directory, project)?'auto' as const:'worktree' as const,
              execution:{...preset}, prompt:j.prompt.trim(),
              label:taskLabel({master_session_id:sessionId, master_source:'Mobile',master_title:readLabel(current.sessions[sessionId].name).title,
                title:j.prompt.trim().slice(0,48)}), dependsOn:j.after.map(n=>ids[n])}
          })
          issuer = launcher(device.deviceId)
          body = tasks.length===1 ? {kind:'dispatch',runId:task.runId,...tasks[0]} : {kind:'batch',runId:task.runId,tasks}
          break
        }
        case 'retry': body={kind:'retry',attemptId:row.attempt}; break
        case 'stopRun': body={kind:'stop', target:{runId:task.runId}}; break
        case 'finishRun': body={kind:'finishRun',runId:task.runId}; break
        case 'convertProject': body={kind:a.kind,sessionId,name:a.name}; break
        case 'fork': body={kind:a.kind,sessionId,turnId:a.turn}; break
        case 'undo': case 'rewind': body={kind:a.kind,sessionId,turnId:a.turn,previewRef:a.previewRef}; break
        default: throw Error('不支持此操作')
      }
      return ledger.command({type:'command',operationId:request,body},issuer)
    })
    if (result.type !== 'receipt'||result.result.status!=='accepted')
      throw Error(result.type==='receipt'&&result.result.status==='rejected'? result.result.reason:'未确认操作结果')
    const r=result.result
    if (a.kind==='finishRun' && r.state==='pending') throw Error('仍有进行中的任务，无法结案')
    if (r.ref?.startsWith('feature/')) {
      for (let n=0;n<240 && live();n++) {
        const v = JSON.parse((await ledger.item(r.ref))||'{}')
        if (v.state==='completed') return {...v,ref:r.ref}
        if (v.state!=='pending') throw Error(v.reason || '操作结果待核对')
        await sleep(200)
      }
      throw Error('任务仍在处理，请在电脑上核对')
    }
    return {sessionId:r.sessionId,state:r.state}
  }
  return async ({action,request}:Input,version:number) => {
    let data: string
    try { data=JSON.stringify(await execute(action, request, version)) }
    catch (e) { data=JSON.stringify({error:e instanceof Error ? e.message : '无法完成操作'}) }
    if (data.length>6000000) data=JSON.stringify({error:'内容过大，请在电脑查看'})
    for(let i=0;live() && i<data.length;i+=24000) {
      send({type:'phone.result',request,data:data.slice(i,i+24000),more:i+24000<data.length})
      if (i && i%96000===0) await sleep(15)
    }
  }
}
