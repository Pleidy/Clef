import type { ListItem } from './ui'
import { ChecklistCard } from './checklist'
import { bookkeeping, claudeUpdates, missingHistory, missingStart, terminalRuns, toolImages, turnChecklist } from '@clef/provider-admin/turns'
import { memo, Suspense, useEffect, useMemo, useReducer, useState } from 'react'
import { type ExternalTurn, type ExternalFileChange } from '@clef/contracts'
import { MessageBlocks, DiffViewer, ExternalLink, type Preview, type TurnImage } from '@clef/desktop-ui'
import { Gallery } from '@clef/desktop-ui/messages'
import { type dialogue, recordedAction, type Route, type SessionRow } from '../ports'
import { PromptActions, UserPrompt } from './prompt'
import { RecordedQuestion } from './quick-reply'
import { Dispatch, dispatched, operationLabel, Process, Running, type RunningState, SummaryLine, type Action, type Part } from './process'
import { t } from './language'
import { fileUrl, projectLink, turnFile } from './turn-files'

export { recordedAction }

type DeliveryCache = Map<string, { src?:string; error?:'missing'|'denied'; checked?:string|number }>

type Props = {
  codex?:boolean
  deliveryCache: DeliveryCache
  revision?: string | number
  latest?:boolean
  running?:RunningState
  id: string; turn:ExternalTurn; rows: SessionRow[]; navigate(route: Route): void
  open(href: string): void; workspace?: string; preview?: Preview
  resolveFile?: (text: string, explicit?: boolean) => string | undefined
}

export function recordedOperation(live: Awaited<ReturnType<typeof dialogue>>['live']) {
  const current = live?.tools?.findLast(tool => tool.status === 'running' && !bookkeeping(tool.name))
  return current && operationLabel(recordedAction(current))
}

export function recordedItems({ turns, onVisible, running, waiting, deliveryCache=new Map(), ...props }: Omit<Props,'turn'|'deliveryCache'> & {
  deliveryCache?:DeliveryCache; turns:ExternalTurn[]; onVisible?(visible:boolean):void; waiting?:boolean
}) {
  const last=turns.at(-1)
  const items:ListItem[] = turns.map(turn => ({
    live:turn.status==='running', reply: !!turn.answer,
    questions: turn.user ? [turn.user] : [],
    search: () => [turn.answer ?? '',turn.error ?? '',turn.followUp?.title ?? '',turn.followUp?.recap ?? '',
      ...turn.followUp?.options ?? [],...turn.deliveries?.map(d=>d.caption ?? '') ?? [],...turn.process.flatMap(item =>
      item.kind==='tool' ? [item.tool.summary,item.output ?? ''] :
      item.kind==='steps' ? (!running && turn.status==='running' ? [] : item.steps.map(s=>s.title)) :
      item.kind==='question' ? [item.question.title ?? '',item.question.answer ?? ''] : [item.text])],
    key: String(turn.number), height: 194, content: <RecordedTurn {...props} deliveryCache={deliveryCache} turn={turn} latest={turn===last} running={turn===last ? running : undefined}/>
  }))
  const plan=!running && last?.status==='running' && turnChecklist.get(last)
  if (plan) items.push({key:last.number+'/plan',height:230,search:()=>plan.steps.map(s=>s.title),
    content:<ChecklistCard plan={plan} onVisible={onVisible}/>})
  if (waiting || running && !last) items.push({key:'running',height:32,
    content:<Running {...running} label={waiting ? t('等待子会话','Waiting for children') : running?.label}/>})
  return items
}

function TerminalRun({command,output}:{command:string,output?:string}) {
  const [open,set]=useState(false)
  return <div className="segment">
    <SummaryLine items={[{category:'command',text:t('已在终端运行 ','Ran in terminal ')+command}]}
      expanded={open} toggle={()=>set(!open)}/>
    {open && <div className="op-detail"><pre>$ {command}{output && '\n'+output}</pre></div>}
  </div>
}

function localImage(href:string, externalId:string, name:string):TurnImage {
  const load = async () => {
    const result=await window.clef.readLocalFile({href,externalId})
    if (result.kind!=='image') throw Error('image-unavailable')
    return result.src
  }
  return {artifactId:href,ref:name,summary:name,localPath:href,src:'',thumbnail:load,original:load}
}

function Delivery({item,id,workspace,open,cache,revision,send}:Pick<Props,'id'|'workspace'|'open'|'revision'> & {
  item:NonNullable<ExternalTurn['deliveries']>[number]; cache:DeliveryCache; send:string
}) {
  const [,refresh]=useReducer(n=>n+1,0)
  const files=useMemo(()=>item.files.map(path=>{
    const href=path.startsWith('/') ? fileUrl(path) : workspace ? turnFile(workspace,path).href : ''
    const key=send+'/'+href
    const image=/\.(?:png|jpe?g|webp|gif)$/i.test(path)
    const load=async()=>{
      const cached=cache.get(key)
      if (cached?.src) return cached.src
      const file=await window.clef.readLocalFile({href,externalId:id}).catch(()=>undefined)
      if (file?.kind==='image') {
        cache.set(key,{src:file.src})
        if (cached?.error) refresh()
        return file.src
      }
      cache.set(key,{error:file?.kind==='missing'?'missing':'denied',checked:revision})
      refresh()
      return ''
    }
    return {path,href,key,image,load}
  }),[item.files,workspace,send,id,cache,revision])
  useEffect(()=>{
    for (const {href,key,image,load} of files) {
      const cached=cache.get(key)
      if (!href || cached && (!cached.error || cached.checked===revision)) continue
      if (image) {
        if (cached?.error) void load()
        continue
      }
      void window.clef.localFileExists({href,externalId:id}).then(exists=>{
        cache.set(key,exists ? {} : {error:'missing',checked:revision})
        if (!exists || cached?.error) refresh()
      },()=>{cache.set(key,{error:'denied',checked:revision}); refresh()})
    }
  },[files,cache,id,revision])
  const images:TurnImage[]=[]
  const links=files.map(({path,href,key,image,load},i)=>{
    const name=path.split('/').at(-1) || path
    const cached=cache.get(key)
    if (!href || cached?.error) return <span key={i} title={path}>{name} · {cached?.error==='missing'
      ? t('文件已被清理','No longer available') : t('未授权访问此文件','File not authorized')}</span>
    if (image) {
      images.push({artifactId:key,ref:path,summary:name,localPath:href,src:cached?.src ?? '',thumbnail:load,original:load})
      return null
    }
    return <button key={i} title={path} onClick={()=>open(href)}>{name} <ExternalLink size={13}/></button>
  })
  return <div className="du du-messages recorded-delivery">
    {item.caption && <div>{item.caption}</div>}
    {!!images.length && <Gallery images={images} onOpenFile={open}
      onRevealFile={href=>window.clef.revealLocalFile({href,externalId:id})}/>}
    {links}
  </div>
}

const RecordedTurn = memo(function RecordedTurn({ id, codex, latest, running, turn, deliveryCache, revision, rows, navigate, open, workspace, resolveFile, preview }: Props) {
  const { files,durationMs:ms,answer } = turn
  const follow=turn.followUp
  const waiting=latest && follow?.blocked && turn.status==='completed'
  function text(value: string, key: string) {
    return <div className="record-text" key={key}><Suspense fallback={<p>{value}</p>}>
      <MessageBlocks onLink={open} resolveFile={resolveFile} locale={document.documentElement.lang === 'en' ? 'en' : 'zh-CN'}
        renderImage={(src,alt)=>{
          if (!workspace) return
          const href=projectLink(workspace,src)
          if (!href || !/\.(?:png|jpe?g|webp|gif)$/i.test(href)) return
          return <Gallery inline={0} images={[localImage(href,id,alt || src)]} onOpenFile={open}/>
        }}
        blocks={[{sessionId:id,turnId:key,messageId:key,blockId:key,version:1,mode:'final',kind:'text',text:value}]}/>
    </Suspense><PromptActions reply text={value}/></div>
  }
  const parts:Part[] = []
  let terminal
  let pending = false
  for (const [index,item] of turn.process.entries()) {
    switch (item.kind) {
      case 'tool': {
        if (terminalRuns.has(item.tool)) {
          terminal=<TerminalRun command={item.tool.summary} output={item.output}/>
          break
        }
        const delivery=turn.deliveries?.find(d=>d.index===index)
        if (delivery) {
          parts.push({body:<Delivery send={turn.number+'/'+index} cache={deliveryCache} revision={revision}
            item={delivery} id={id} workspace={workspace} open={open}/>})
          break
        }
        const op: Action = recordedAction(item.tool)
        if (op.category === 'internal') continue
        if (preview) op.images=toolImages.get(item.tool)?.map(({file})=>({
          artifactId:file,ref:file,summary:op.value,src:'',
          thumbnail:()=>preview(file,false),original:()=>preview(file,true)
        }))
        op.exitCode=item.exitCode
        op.output=item.output
        const tasks=dispatched(op,rows)
        if (tasks.length) {
          op.category='agent'
          op.card=<Dispatch rows={tasks} navigate={navigate}/>
        }
        parts.push(op)
        break
      }
      case 'steer':
        parts.push({body:<UserPrompt prefix={t('插话','Steer')+' · '} text={item.text}
          onLink={open} resolveFile={resolveFile} preview={preview}
          attachments={item.images?.map(img=>({id:img.file,name:img.name,image:true}))}/>})
        break
      case 'notification':
        if (item.text!==missingHistory) parts.push({name:'notification',category:'thinking',status:'done',value:item.text,
          card:item.outputFile?.startsWith('/') && <button className="link" onClick={()=>open(fileUrl(item.outputFile!))}>{item.outputFile}</button>})
        break
      case 'thinking': parts.push({name:item.kind,category:'thinking',status:'done',value:item.text}); break
      case 'commentary': parts.push({body:text(item.text,'text'+index),text:item.text,progress:claudeUpdates.has(item)}); break
      case 'question':
        pending ||= !item.question.answer
        parts.push({body:<RecordedQuestion question={item.question}/>})
        break
      case 'steps': break
    }
  }
  const activePlan=running && turnChecklist.get(turn)
  const changes=!!files.length && <Changes open={open} workspace={workspace} files={files} source={codex ? {id,number:turn.number} : undefined}/>
  if (answer) parts.push({body:text(answer,'final'),text:answer})
  return <>
    {missingStart(turn) && <small role="status">{t(missingHistory,'Earlier records are no longer on this computer')}</small>}
    {turn.cleared && <div className="clear-line">{t('对话已清空','Conversation cleared')}</div>}
    {turn.user!==undefined && <UserPrompt text={turn.user} onLink={open} resolveFile={resolveFile} preview={preview}
      attachments={turn.images?.map(img => ({id:img.file,name:img.name,image:true}))}/>}
    <div className={terminal ? 'turn-response turn-process' : 'turn-response'}>{terminal}<Process parts={parts}
      running={pending || follow?.blocked ? undefined : running}
      tail={running && <>{changes}{activePlan && <ChecklistCard plan={activePlan}/>}</>}
      plan={!running && turn.status!=='running' ? turnChecklist.get(turn) : undefined} answer={!!answer} completed={turn.status==='completed' && !pending && !turn.error}
      ms={ms ?? (turn.endedAt != null && turn.startedAt != null ? turn.endedAt-turn.startedAt : undefined)}/>
      {turn.status==='stopped' && <small role="status">{t('已停止','Stopped')}</small>}
      {turn.status==='failed' && <div role="status" data-status="failed">{t('失败','Failed')} · {turn.error}</div>}
      {!running && changes}
      {follow && <section className="recorded-follow" aria-label={t('Claude 提问','Claude question')}>
        {follow.recap && <p>{follow.recap}</p>}
        <b>{follow.title}</b>
        {!!follow.options.length && <ul>{follow.options.map((label,i)=><li key={i}>{label}</li>)}</ul>}
        <small>{waiting ? t('待确认 · 请在 Claude 中选择','Awaiting confirmation · Choose in Claude') :
          t('Claude 中的提问记录','Question recorded in Claude')}</small>
      </section>}
    </div>
  </>
}, (a,b)=>a.turn===b.turn && a.running?.label===b.running?.label && a.running?.start===b.running?.start && !!a.running===!!b.running && a.latest===b.latest && a.id===b.id && a.workspace===b.workspace &&
  a.rows.length===b.rows.length && a.rows.every((row,i)=>row===b.rows[i]))
export function Changes({ files, open, workspace, source }: { files: ExternalFileChange[]; open(href: string): void; workspace?: string; source?:{id:string,number:number} }) {
  const [expanded,expand]=useState(false)
  const [patches,setPatches]=useState<ExternalFileChange[]>()
  const [failed,fail]=useState(false)
  useEffect(()=>{
    if(!source || !expanded)return
    let cancelled=false
    fail(false)
    void window.clef.providerAdmin({kind:'detail',driver:'codex',nativeId:source.id,dialogue:true,fullTurn:source.number}).then(page=>{
      if(!cancelled){
        if(page.kind==='detail')setPatches(page.files)
        else fail(true)
      }
    },()=>{if(!cancelled)fail(true)})
    return ()=>{cancelled=true}
  },[source?.id,source?.number,expanded])
  const counts = (list: ExternalFileChange[]) => <>
    <b data-status="done">+{list.reduce((n, f) => n + f.additions, 0)}</b>
    <b data-status="failed">−{list.reduce((n, f) => n + f.deletions, 0)}</b>
  </>
  return <details className="ext-card ext-changes" onToggle={source ? e=>expand(e.currentTarget.open) : undefined}>
    <summary>{files.length} {t('个文件变更', 'files changed')} {counts(files)}
      <span className="ext-view">{t('查看', 'Review')}</span><span className="ext-hide">{t('收起', 'Collapse')}</span>
    </summary>
    {source && !patches && <p>{failed ? t('读取变更失败','Could not load changes') : t('正在读取变更…','Loading changes…')}</p>}
    {(patches ?? files).map(file => <details key={file.path}>
      <summary title={file.path}>
        {workspace || file.path.startsWith('/') ?
          <button className="clip stretch" onClick={() => open(turnFile(workspace ?? '/', file.path).href)}>
            {file.path.split('/').at(-1)} <ExternalLink size={14}/>
          </button> : <span className="clip stretch">{file.path}</span>}
        {counts([file])}

      </summary>
      {file.patch && <Suspense><DiffViewer locale={document.documentElement.lang === 'en' ? 'en' : 'zh-CN'} files={[file]} patch={file.patch}/></Suspense>}
    </details>)}
  </details>
}
