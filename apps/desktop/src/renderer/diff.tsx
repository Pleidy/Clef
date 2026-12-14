import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button, CornerUpLeft, MessageSquare, X, GitBranch } from '@clef/desktop-ui'
import { patchRows, VirtualList, Highlight, type Edit } from '@clef/desktop-ui/diff'
import type { FeatureProgress, MergePreview, SessionTurn } from '@clef/contracts'
import type { SessionRow } from '../ports'
import { Icon } from './ui'
import { useTask } from './actions'
import { t } from './language'
import { useCompact } from './shell'

export type TurnAction = { kind: 'diff' | 'undo' | 'rewind'; turn: SessionTurn; restored?: boolean }

export function Restore({ action, close, restoredTurn }: { action: TurnAction; close(): void; restoredTurn(): void }) {
  const { kind, turn } = action
  const { sessionId, turnId } = turn
  const [preview, setPreview] = useState<FeatureProgress & { ref?: string }>()
  const dialog = useRef<HTMLDialogElement>(null)
  const { busy, run, message } = useTask()
  function restore(previewRef?: string) {
    if (kind === 'diff') return
    return run(async () => {
      const result = await window.clef.sessionAction({ kind, sessionId, turnId, previewRef })
      if (result.state !== 'completed') {
        setPreview(undefined)
        const errors: Record<string, string> = {
          'context-unavailable': t('执行端无法回到此轮之前。', 'The provider cannot restore this conversation.'),
          'checkpoint-unavailable': t('缺少可恢复的检查点。', 'A restorable checkpoint is missing.'),
          'workspace-busy': t('工作区正在使用中。', 'Workspace busy.'),
          'stale-preview': t('预览已失效，请重新预览。', 'Preview expired. Reopen to review.')
        }
        return errors[result.reason ?? ''] ?? result.reason ?? t('结果待核对', 'Result unknown')
      }
      if (previewRef) restoredTurn()
      else setPreview(result)
    })
  }
  useEffect(() => {
    dialog.current!.showModal()
    void restore()
  }, [])
  const rewind = kind === 'rewind'
  return <dialog ref={dialog} onCancel={close} className="modal restore">
    <h2 className="flex">{rewind ? t('回退到本轮之前', 'Rewind to before this turn') : t('撤销本轮改动', 'Undo changes from this turn')}
      <span className="stretch"/><button onClick={close} aria-label={t('关闭', 'Close')}><Icon name="close"/></button>
    </h2>
    {preview && <>
      <p>{rewind ? t('将移除本轮及后续对话，并恢复以下文件。', 'This turn and later messages will be removed and these files restored.') :
        t('仅恢复本轮修改的文件，保留对话。', 'Restore only this turn’s files and keep the conversation.')}</p>
      <p>{t('影响轮次', 'Affected turns')} · {preview.turnIds?.length}</p>
      {preview.files?.length ? preview.files.map(path => <div className="file" key={path}>{path}</div>) : t('没有文件变更', 'No files changed')}
      <div className="flex actions"><span className="stretch"/>
        <button disabled={busy} onClick={close}>{t('取消', 'Cancel')}</button>
        <button disabled={busy} className="danger" onClick={() => restore(preview.ref)}>
          {rewind ? t('确认回退', 'Confirm rewind') : t('确认撤销', 'Confirm undo')}
        </button>
      </div>
    </>}
    <output>{busy ? t('正在处理…', 'Working…') : message}</output>
  </dialog>
}

type Side = 'before' | 'after'

export function Patch({ patch, path, row, attemptId, split, review, conflict, close }: {
  patch: string; path: string; row: SessionRow; attemptId: string; split: boolean; review: boolean; conflict?: MergePreview; close(): void
}) {
  const [line, select] = useState<{ side: Side; number: number }>()
  const [text, setText] = useState('')
  const { busy, run, message } = useTask()
  const compact = useCompact()
  const rows = useMemo(() => {
    const { rows } = patchRows(patch, split)
    if (conflict || review && (!compact || split)) return rows
    return rows.filter((item, i) => {
      if ('note' in item) return !item.note.startsWith('@@')
      if (item.left?.type !== 'context') return true
      return [rows[i - 1], rows[i + 1]].some(r => r && !('note' in r) && r.left?.type !== 'context')
    })
  }, [patch, split, review, conflict, compact])
  function cell(edit: Edit | undefined, side: Side) {
    if (!edit) return <div/>
    const number = edit[side]!
    const selected = line?.number === number && line.side === side
    return <div className={'patch-code ' + edit.type} data-selected={selected}>
      {review ? <button title={t('批注', 'Comment')} onClick={() => select({ number, side })}>{number}</button> : <span>{number}</span>}
      <i>{conflict ? '' : edit.type === 'add' ? '+' : edit.type === 'remove' ? '−' : ''}</i>
      <code><Highlight text={edit.text} language={path.split('.').at(-1)!}/></code>
    </div>
  }
  function render(index: number): ReactNode {
    const item = rows[index]
    if ('note' in item) {
      if (conflict && index === 0 && item.note.startsWith('@@')) return null
      return <div className="patch-hunk">{item.note}
        {review && item.note.startsWith('@@') && <small>{t('点击行号添加批注', 'Click a line number to comment')}</small>}
      </div>
    }
    const edit = item.left ?? item.right!
    const prev = rows[index - 1]
    const active = line && (line.side === 'before' ? item.left?.before : item.right?.after) === line.number
    const before = edit.type === 'remove'
    const side = line?.side === 'before' ? t('修改前', 'Before') : t('修改后', 'After')
    return <>
      {conflict && edit.type !== 'context' && (!prev || 'note' in prev || (prev.left ?? prev.right!).type !== edit.type) &&
        <div className="patch-side"><GitBranch size={14}/>{before ? conflict.targetBranch : conflict.branch}
          <small>{before ? t('当前分支', 'Current branch') : t('传入更改', 'Incoming changes')}</small>
        </div>}
      {split ? <div className="patch-pair">{cell(item.left, 'before')}{cell(item.right, 'after')}</div> :
        cell(edit, before ? 'before' : 'after')}
      {active && <form className="patch-comment" onSubmit={e => {
        e.preventDefault()
        void run(async () => {
          const result = await window.clef.taskAction({ kind: 'resume', sessionId: row.session, attemptId,
            prompt: path + ':' + line.number + ' · ' + side + '\n' + text })
          if (result.status === 'accepted') close()
          else return result.status === 'rejected' ? result.reason : t('待核对', 'Unconfirmed')
        })
      }} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); select(undefined) } }}>
        <div className="flex"><MessageSquare size={14}/><b>{t('行内批注', 'Line comment')}</b>
          <small className="stretch clip">{path.split('/').at(-1)} · {t('第 ', 'Line ')}{line.number}{t(' 行', '')} · {side}</small>
          <button type="button" onClick={() => select(undefined)} aria-label={t('关闭批注', 'Close comment')}><X size={14}/></button>
        </div>
        <textarea required autoFocus value={text} onChange={e => setText(e.target.value)} aria-label={t('批注', 'Comment')}/>
        <div className="flex"><small className="stretch clip">{t('接收方', 'To')} · {row.title}</small>
          <Button tone="plain" onClick={() => select(undefined)}>{t('取消', 'Cancel')}</Button>
          <Button tone="primary" type="submit" disabled={busy}><CornerUpLeft size={14}/>{t('发回原会话', 'Send to session')}</Button>
        </div>
        {message && <output>{message}</output>}
      </form>}
    </>
  }
  return <div className={'patch-lines' + (conflict ? ' conflict-lines' : '')}>
    {rows.length > 80 ? <VirtualList count={rows.length} render={render} itemKey={i => String(i)}/> :
      rows.map((_, i) => <div key={i}>{render(i)}</div>)}
  </div>
}
