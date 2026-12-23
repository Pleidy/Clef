import { memo, Suspense, type ReactNode } from 'react'
import { parseSystemNotification, type ExternalFileChange, type ExternalTool } from '@clef/contracts'
import { MessageBlocks, DiffViewer, ExternalLink, type Preview } from '@clef/desktop-ui'
import type { Route, SessionRow } from '../ports'
import { PromptActions, UserPrompt } from './prompt'
import type { Dialogue } from './external-history'
import { Dispatch, dispatched, Operations, Process, Thinking, type Action } from './process'
import { t } from './language'
import { fileUrl, turnFile } from './turn-files'

export function recordedAction(tool: Pick<ExternalTool, 'name' | 'summary' | 'durationMs'> & { status: string }): Action {
  return { name: tool.name, value: tool.summary, status: tool.status, ms: tool.durationMs,
    command: /^(Bash|exec_command|shell|shell_command|run_command)$/i.test(tool.name) ? tool.summary : undefined }
}

type Props = {
  id: string; messages: Dialogue; rows: SessionRow[]; navigate(route: Route): void
  open(href: string): void; live?: boolean; workspace?: string; preview?: Preview
  resolveFile?: (text: string) => string | undefined; clear: boolean
}

export function recordedItems({ messages, clearedAt, ...props }: Omit<Props,'clear'> & { clearedAt?: number[] }) {
  const turns: Dialogue[] = []
  const cuts = new Set(clearedAt)
  const items: number[] = []
  for (const [index, m] of messages.entries()) {
    if (!turns.length || cuts.has(index) || m.role === 'user' && !parseSystemNotification(m.text)) {
      turns.push([])
      items.push(index)
    }
    turns.at(-1)!.push(m)
  }
  return turns.map((part, i) => ({
    reply: part.some(m => m.role !== 'user' && !!m.text && !parseSystemNotification(m.text)),
    questions: part[0].role === 'user' && part[0].text && !parseSystemNotification(part[0].text) ? [part[0].text] : [],
    search: () => part.flatMap(m => [
      ...(m.role === 'user' && !parseSystemNotification(m.text) ? [] : [m.text]),
      m.meta?.thinking ?? '', ...m.meta?.tools?.map(tool => tool.summary) ?? [], ...Object.values(m.outputs ?? {})
    ]),
    key: String(items[i]), height: 194, content: <RecordedTurn {...props} messages={part}
      live={props.live && i === turns.length - 1} clear={cuts.has(items[i])}/>
  }))
}

const RecordedTurn = memo(function RecordedTurn({ id, messages, rows, navigate, open, live, clear, workspace, resolveFile, preview }: Props) {
  const user = messages[0].role === 'user' && !parseSystemNotification(messages[0].text) ? messages[0] : undefined
  const count = messages.reduce((n, m) => n + (m.meta?.tools?.length ?? 0), 0)
  const files = messages.flatMap(m => m.meta?.files ?? [])
  const durations = messages.flatMap(m => m.meta?.durationMs == null ? [] : [m.meta.durationMs])
  const ms = durations.length ? durations.reduce((a,b) => a+b) : undefined
  function text(value: string, key: string) {
    return <div className="record-text" key={key}><Suspense fallback={<p>{value}</p>}>
      <MessageBlocks onLink={open} resolveFile={resolveFile} locale={document.documentElement.lang === 'en' ? 'en' : 'zh-CN'}
        blocks={[{sessionId:id,turnId:key,messageId:key,blockId:key,version:1,mode:'final',kind:'text',text:value}]}/>
    </Suspense><PromptActions reply text={value}/></div>
  }
  function activity(show: boolean, final: boolean) {
    if (final) {
      const last = messages.findLast(m => m.role !== 'user' && m.text && !parseSystemNotification(m.text))
      return last && text(last.text, 'final')
    }
    const content: ReactNode[] = []
    let ops: Action[] = []
    function flush() {
      if (ops.length) content.push(<Operations key={'ops'+content.length} items={ops}/>)
      ops = []
    }
    for (const [index, m] of messages.entries()) {
      if (m === user) continue
      const note = parseSystemNotification(m.text)
      if (note) {
        flush()
        content.push(<details key={'note'+index} className="ext-system-note">
          <summary>{t('子会话有新消息','New message from a child session')}</summary>
          {note.outputFile?.startsWith('/') && <button className="link" onClick={() => open(fileUrl(note.outputFile!))}>{note.outputFile}</button>}
          <pre>{m.text}</pre></details>)
        continue
      }
      if (show && m.meta?.thinking) { flush(); content.push(<Thinking key={'thought'+index} text={m.meta.thinking}/>) }
      for (const [slot, tool] of (m.meta?.tools ?? []).entries()) {
        if (!show && tool.status !== 'failed' && !m.outputs?.[slot]) continue
        const op = recordedAction(tool)
        op.output = m.outputs?.[slot]
        if (!live && op.status === 'running') op.status = 'stopped'
        const tasks = dispatched(op, rows)
        if (tasks.length) {
          flush()
          content.push(<Dispatch key={'tasks'+content.length} rows={tasks} navigate={navigate}/>)
        } else if (show || op.status === 'failed') ops.push(op)
      }
      if (m.meta?.steps?.length) {
        flush()
        content.push(<div key={'steps'+index} className="ext-steps">{m.meta.steps.map((s, i) =>
          <div key={i} className="ext-line">{s.status === 'done' ? '✓' : s.status === 'failed' ? '×' : '○'} {s.title}</div>)}</div>)
      }
      if (m.text) { flush(); content.push(text(m.text, 'text'+index)) }
    }
    flush()
    return content
  }
  return <>
    {clear && <div className="clear-line">{t('对话已清空','Conversation cleared')}</div>}
    {user && <UserPrompt text={user.text} onLink={open} resolveFile={resolveFile} preview={preview}
      attachments={user.meta?.images?.map(img => ({id:img.file,name:img.name,image:true}))}/>}
    <div className="turn-response"><Process live={!!live} count={count} ms={ms}>{activity}</Process>
      {!!files.length && <Changes open={open} workspace={workspace} files={files}/>}
    </div>
  </>
}, (a,b) => !a.live && !b.live && a.clear === b.clear && a.workspace === b.workspace && a.messages.length === b.messages.length &&
  a.messages.every((m,i) => m === b.messages[i] && (!m.outputs || a.rows === b.rows)))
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
