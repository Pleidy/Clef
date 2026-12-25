import type { ListItem } from './ui'
import { ChecklistCard } from './checklist'
import { missingHistory, missingStart, toolImages, turnChecklist } from '@clef/provider-admin/turns'
import { memo, Suspense } from 'react'
import { type ExternalTurn, type ExternalFileChange } from '@clef/contracts'
import { MessageBlocks, DiffViewer, ExternalLink, type Preview } from '@clef/desktop-ui'
import { recordedAction, type Route, type SessionRow } from '../ports'
import { PromptActions, UserPrompt } from './prompt'
import { RecordedQuestion } from './quick-reply'
import { Dispatch, dispatched, Process, type Action, type Part } from './process'
import { t } from './language'
import { fileUrl, turnFile } from './turn-files'

export { recordedAction }

type Props = {
  id: string; turn:ExternalTurn; rows: SessionRow[]; navigate(route: Route): void
  open(href: string): void; workspace?: string; preview?: Preview
  resolveFile?: (text: string) => string | undefined
}

export function recordedItems({ turns, onVisible, ...props }: Omit<Props,'turn'> & { turns:ExternalTurn[]; onVisible?(visible:boolean):void }) {
  const items:ListItem[] = turns.map(turn => ({
    live:turn.status==='running', reply: !!turn.answer,
    questions: turn.user ? [turn.user] : [],
    search: () => [turn.answer ?? '',turn.error ?? '',...turn.process.flatMap(item =>
      item.kind==='tool' ? [item.tool.summary,item.output ?? ''] :
      item.kind==='steps' ? (turn.status==='running' ? [] : item.steps.map(s=>s.title)) :
      item.kind==='question' ? [item.question.title ?? '',item.question.answer ?? ''] : [item.text])],
    key: String(turn.number), height: 194, content: <RecordedTurn {...props} turn={turn}/>
  }))
  const last=turns.at(-1)
  const plan=last?.status==='running' && turnChecklist.get(last)
  if (plan) items.push({key:last.number+'/plan',height:230,search:()=>plan.steps.map(s=>s.title),
    content:<ChecklistCard plan={plan} onVisible={onVisible}/>})
  return items
}

const RecordedTurn = memo(function RecordedTurn({ id, turn, rows, navigate, open, workspace, resolveFile, preview }: Props) {
  const { files,durationMs:ms,answer } = turn
  function text(value: string, key: string) {
    return <div className="record-text" key={key}><Suspense fallback={<p>{value}</p>}>
      <MessageBlocks onLink={open} resolveFile={resolveFile} locale={document.documentElement.lang === 'en' ? 'en' : 'zh-CN'}
        blocks={[{sessionId:id,turnId:key,messageId:key,blockId:key,version:1,mode:'final',kind:'text',text:value}]}/>
    </Suspense><PromptActions reply text={value}/></div>
  }
  const parts:Part[] = []
  let pending = false
  for (const [index,item] of turn.process.entries()) {
    switch (item.kind) {
      case 'tool': {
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
      case 'commentary': parts.push({body:text(item.text,'text'+index),text:item.text}); break
      case 'question':
        pending ||= !item.question.answer
        parts.push({body:<RecordedQuestion question={item.question}/>})
        break
      case 'steps': break
    }
  }
  if (answer) parts.push({body:text(answer,'final'),text:answer})
  return <>
    {missingStart(turn) && <small role="status">{t(missingHistory,'Earlier records are no longer on this computer')}</small>}
    {turn.cleared && <div className="clear-line">{t('对话已清空','Conversation cleared')}</div>}
    {turn.user!==undefined && <UserPrompt text={turn.user} onLink={open} resolveFile={resolveFile} preview={preview}
      attachments={turn.images?.map(img => ({id:img.file,name:img.name,image:true}))}/>}
    <div className="turn-response"><Process parts={parts} plan={turn.status!=='running' ? turnChecklist.get(turn) : undefined} answer={!!answer} completed={turn.status==='completed' && !pending && !turn.error}
      ms={ms ?? (turn.endedAt != null && turn.startedAt != null ? turn.endedAt-turn.startedAt : undefined)}/>
      {turn.status==='stopped' && <small role="status">{t('已停止','Stopped')}</small>}
      {turn.status==='failed' && <div role="status" data-status="failed">{t('失败','Failed')} · {turn.error}</div>}
      {!!files.length && <Changes open={open} workspace={workspace} files={files}/>}
    </div>
  </>
}, (a,b)=>a.turn===b.turn && a.id===b.id && a.workspace===b.workspace &&
  a.rows.length===b.rows.length && a.rows.every((row,i)=>row===b.rows[i]))
export function Changes({ files, open, workspace }: { files: ExternalFileChange[]; open(href: string): void; workspace?: string }) {
  const counts = (list: ExternalFileChange[]) => <>
    <b data-status="done">+{list.reduce((n, f) => n + f.additions, 0)}</b>
    <b data-status="failed">−{list.reduce((n, f) => n + f.deletions, 0)}</b>
  </>
  return <details className="ext-card ext-changes">
    <summary>{files.length} {t('个文件变更', 'files changed')} {counts(files)}
      <span className="ext-view">{t('查看', 'Review')}</span><span className="ext-hide">{t('收起', 'Collapse')}</span>
    </summary>
    {files.map(file => <details key={file.path}>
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
