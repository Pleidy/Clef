import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button, CornerUpLeft, MessageSquare, X, GitBranch } from '@clef/desktop-ui'
import { patchRows, VirtualList, Highlight, type Edit } from '@clef/desktop-ui/diff'
import type { FeatureProgress, MergePreview, SessionTurn } from '@clef/contracts'
import type { SessionRow } from '../ports'
import { Icon } from './ui'
import { useTask } from './actions'
import { t } from './language'
import { useCompact } from './shell'

export type TurnAction = { kind: 'diff' | 'undo' | 'rewind'; turn: SessionTurn; restored?: boolean; prompt?: string }

export function Restore({ action, close, restoredTurn }: { action: TurnAction; close(): void; restoredTurn(): void }) {
  const { kind, turn } = action
  const { sessionId, turnId } = turn
  const [preview, setPreview] = useState<FeatureProgress & { ref?: string }>()
  const dialog = useRef<HTMLDialogElement>(null)
  const { busy, run, message } = useTask()
  const rewind = kind === 'rewind'
  const [revertFiles, setRevertFiles] = useState(true)
  const [applying, setApplying] = useState(false)
  const [includePossible, include] = useState<string[]>([])
  const [conflicts, choose] = useState<{ path: string; action: 'overwrite' | 'skip' }[]>([])
  const definite = preview?.files ?? []
  const possible = preview?.possibleFiles ?? []
  const unresolved = preview?.conflicts?.some(path => (definite.includes(path) || includePossible.includes(path)) &&
    !conflicts.some(c => c.path === path))
  function file(path: string, mixed: boolean) {
    const selected = includePossible.includes(path)
    return <li key={path}>
      <label className="stretch">{mixed && <input type="checkbox" disabled={busy} checked={selected}
        onChange={() => include(selected ? includePossible.filter(p => p !== path) : [...includePossible, path])}/>}
        {path}</label>
      {preview?.conflicts?.includes(path) && <>
        <strong>{t('冲突', 'Conflict')}</strong>
        <select aria-label={t('处理冲突', 'Resolve conflict') + ' ' + path} disabled={busy || mixed && !selected}
          value={conflicts.find(c => c.path === path)?.action ?? ''} onChange={e => {
            const action = e.target.value as 'overwrite' | 'skip'
            choose([...conflicts.filter(c => c.path !== path), { path, action }])
          }}>
          <option value="" disabled>{t('请选择', 'Choose')}</option>
          <option value="skip">{t('跳过', 'Skip')}</option>
          <option value="overwrite">{t('覆盖', 'Overwrite')}</option>
        </select>
      </>}
    </li>
  }
  const fileList = <>
    {!!preview?.conflicts?.length && <p>{t('冲突文件在本轮结束后有改动。覆盖会丢弃这些改动。', 'Overwriting a conflict discards changes made after this turn.')}</p>}
    {!!definite.length && <ul className="restore-files">{definite.map(path => file(path, false))}</ul>}
    {!!possible.length && <>
      <b>{t('可能混入', 'Possibly unrelated')}</b> · {t('仅撤销勾选的文件', 'Only checked files will be restored')}
      <ul className="restore-files">{possible.map(path => file(path, true))}</ul>
    </>}
  </>
  function restore(previewRef?: string, files = revertFiles) {
    if (kind === 'diff') return
    if (!previewRef) setPreview(undefined)
    setApplying(!!previewRef)
    return run(async () => {
      const result = await window.clef.sessionAction({
        kind, sessionId, turnId, previewRef, ...(rewind && { revertFiles: files }),
        ...(previewRef && files && { includePossible, conflicts }),
      })
      if (result.reason === 'file-conflict') {
        setPreview({ ...result, ref: previewRef })
        return
      }
      if (result.state !== 'completed') {
        setPreview(undefined)
        const errors: Record<string, string> = {
          'context-unavailable': t('执行端无法回到此轮之前。', 'The provider cannot restore this conversation.'),
          'checkpoint-unavailable': t('缺少可恢复的检查点。', 'A restorable checkpoint is missing.'),
          'rewind-failed': t('回退失败，请检查文件冲突或取消撤销文件改动。', 'Undo failed. Check for conflicts or uncheck Revert file changes.'),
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
    if (rewind) dialog.current!.focus()
    void restore()
  }, [])
  useEffect(() => {
    // Disabling the checkbox while refreshing can move keyboard focus to the document.
    const modal = dialog.current
    if (rewind && !busy && modal?.open && !modal.contains(document.activeElement)) modal.focus()
  }, [rewind, busy])
  if (rewind) {
    const locked = applying && busy
    const count = preview?.turnIds?.length
    const confirm = () => {
      if (!busy && !unresolved && preview?.ref) void restore(preview.ref)
    }
    return <dialog ref={dialog} className="modal rewind" aria-labelledby="rewind-title"
      onCancel={event => locked ? event.preventDefault() : close()}
      onKeyDown={event => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.target instanceof HTMLButtonElement || event.target instanceof HTMLSelectElement) return
        event.preventDefault()
        confirm()
      }}>
      <header>
        <h2 id="rewind-title">{t('确认回退', 'Confirm Undo')}</h2>
        <button type="button" disabled={locked} onClick={close} aria-label={t('关闭', 'Close')}><X size={17}/></button>
      </header>
      <p>{preview && !definite.length && !includePossible.length
        ? t('本次回退不会修改代码文件，将移除本轮及后续对话并将原有内容放回输入框。',
          'Files will stay unchanged. This turn and later messages will be removed and the original prompt returned to the composer.')
        : t('将移除本轮及后续对话' + (count ? '（共 ' + count + ' 轮）' : '') + '，并将原有内容放回输入框。',
          'This turn and later messages' + (count ? ' (' + count + ' total)' : '') + ' will be removed and the original prompt returned to the composer.')}</p>
      <label>
        <input type="checkbox" checked={revertFiles} disabled={busy} onChange={event => {
          const checked = event.currentTarget.checked
          setRevertFiles(checked)
          void restore(undefined, checked)
        }}/>
        {t('同时撤销文件改动', 'Revert file changes')}
      </label>
      {revertFiles && fileList}
      {(busy || message) && <output>{busy ? t('正在处理…', 'Working…') : message}</output>}
      <footer>
        <button type="button" disabled={locked} onClick={close}>{t('取消', 'Cancel')}</button>
        <button type="button" disabled={busy || !preview?.ref || unresolved} onClick={confirm}>
          {t('确认', 'Confirm')} <CornerUpLeft aria-hidden size={14}/>
        </button>
      </footer>
    </dialog>
  }
  return <dialog ref={dialog} onCancel={close} className="modal restore">
    <h2 className="flex">{t('撤销本轮改动', 'Undo changes from this turn')}
      <span className="stretch"/><button onClick={close} aria-label={t('关闭', 'Close')}><Icon name="close"/></button>
    </h2>
    {preview && <>
      <p>{t('仅恢复本轮修改的文件，保留对话。', 'Restore only this turn’s files and keep the conversation.')}</p>
      <p>{t('影响轮次', 'Affected turns')} · {preview.turnIds?.length}</p>
      {definite.length || possible.length ? fileList : t('没有文件变更', 'No files changed')}
      <div className="flex actions"><span className="stretch"/>
        <button disabled={busy} onClick={close}>{t('取消', 'Cancel')}</button>
        <button disabled={busy || unresolved} className="danger" onClick={() => restore(preview.ref)}>
          {t('确认撤销', 'Confirm undo')}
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
