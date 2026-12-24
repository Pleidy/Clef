import { missingHistory, missingStart } from '@clef/provider-admin/turns'
import { memo, Suspense, type ReactNode } from 'react'
import { type ExternalTurn, type ExternalFileChange, type ExternalTool } from '@clef/contracts'
import { MessageBlocks, DiffViewer, ExternalLink, type Preview } from '@clef/desktop-ui'
import type { Route, SessionRow } from '../ports'
import { PromptActions, UserPrompt } from './prompt'
import { RecordedQuestion } from './quick-reply'
import { Dispatch, dispatched, Operations, Process, Thinking, type Action } from './process'
import { t } from './language'
import { fileUrl, turnFile } from './turn-files'

export function recordedAction(tool: Pick<ExternalTool, 'name' | 'summary' | 'durationMs'> & { status: string }): Action {
  return { name: tool.name, value: tool.summary, status: tool.status, ms: tool.durationMs,
    command: /^(Bash|exec_command|shell|shell_command|run_command)$/i.test(tool.name) ? tool.summary : undefined }
}

type Props = {
  id: string; turn:ExternalTurn; rows: SessionRow[]; navigate(route: Route): void
  open(href: string): void; workspace?: string; preview?: Preview
  resolveFile?: (text: string) => string | undefined
}

export function recordedItems({ turns, ...props }: Omit<Props,'turn'> & { turns:ExternalTurn[] }) {
  return turns.map(turn => ({
    reply: !!turn.answer,
    questions: turn.user ? [turn.user] : [],
    search: () => [turn.answer ?? '',turn.error ?? '',...turn.process.flatMap(item =>
      item.kind==='tool' ? [item.tool.summary,item.output ?? ''] :
      item.kind==='steps' ? item.steps.map(s=>s.title) :
      item.kind==='question' ? [item.question.title ?? '',item.question.answer ?? ''] : [item.text])],
    key: String(turn.number), height: 194, content: <RecordedTurn {...props} turn={turn}/>
  }))
}

const RecordedTurn = memo(function RecordedTurn({ id, turn, rows, navigate, open, workspace, resolveFile, preview }: Props) {
  const { files,operations:count,durationMs:ms,answer } = turn
  const live = turn.status==='running'
  function text(value: string, key: string) {
    return <div className="record-text" key={key}><Suspense fallback={<p>{value}</p>}>
      <MessageBlocks onLink={open} resolveFile={resolveFile} locale={document.documentElement.lang === 'en' ? 'en' : 'zh-CN'}
        blocks={[{sessionId:id,turnId:key,messageId:key,blockId:key,version:1,mode:'final',kind:'text',text:value}]}/>
    </Suspense><PromptActions reply text={value}/></div>
  }
  function activity(show: boolean, final: boolean) {
    if (final) return answer && text(answer,'final')
    const content: ReactNode[] = []
    let ops: Action[] = []
    function flush() {
      if (ops.length) content.push(<Operations key={'ops'+content.length} items={ops}/>)
      ops = []
    }
    for (const [index,item] of turn.process.entries()) {
      if (item.kind==='tool') {
        if (!show && item.tool.status!=='failed' && !item.output) continue
        const op=recordedAction(item.tool)
        op.exitCode=item.exitCode
        op.output=[op.status !== 'failed' && item.exitCode ? t('退出码 ','Exit code ')+item.exitCode : '',item.output].filter(Boolean).join('\n')
        const tasks=dispatched(op,rows)
        if (tasks.length) {
          flush()
          content.push(<Dispatch key={'tasks'+index} rows={tasks} navigate={navigate}/>)
        } else if (show || op.status==='failed') ops.push(op)
        continue
      }
      flush()
      if (item.kind==='steer') content.push(<UserPrompt key={index} prefix={t('插话','Steer')+' · '} text={item.text}
        onLink={open} resolveFile={resolveFile} preview={preview}
        attachments={item.images?.map(img=>({id:img.file,name:img.name,image:true}))}/>)
      if (item.kind==='notification' && item.text!==missingHistory) content.push(<details key={index} className="ext-system-note">
        <summary>{t('后台通知','Background notification')}</summary>
        {item.outputFile?.startsWith('/') && <button className="link" onClick={()=>open(fileUrl(item.outputFile!))}>{item.outputFile}</button>}
        <pre>{item.text}</pre></details>)
      if (item.kind==='thinking' && show) content.push(<Thinking key={index} text={item.text}/>)
      if (item.kind==='commentary') content.push(text(item.text,'text'+index))
      if (item.kind==='question') content.push(<RecordedQuestion key={index} question={item.question}/>)
      if (item.kind==='steps') content.push(<div key={index} className="ext-steps">{item.steps.map((s,i)=>
        <div key={i} className="ext-line">{s.status==='done'?'✓':s.status==='failed'?'×':'○'} {s.title}</div>)}</div>)
    }
    flush()
    if (answer) content.push(text(answer,'final'))
    return content
  }
  return <>
    {missingStart(turn) && <small role="status">{t(missingHistory,'Earlier records are no longer on this computer')}</small>}
    {turn.cleared && <div className="clear-line">{t('对话已清空','Conversation cleared')}</div>}
    {turn.user!==undefined && <UserPrompt text={turn.user} onLink={open} resolveFile={resolveFile} preview={preview}
      attachments={turn.images?.map(img => ({id:img.file,name:img.name,image:true}))}/>}
    <div className="turn-response"><Process live={!!live} count={count} ms={ms}>{activity}</Process>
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
