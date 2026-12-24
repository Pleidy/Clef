import { useEffect, useMemo, useRef, useState } from 'react'
import { patchRows } from '@clef/desktop-ui/diff'
import type { FilePage, MergePreview } from '@clef/contracts'
import {
  ArrowLeft, ArrowRight, ArrowUpRight, Button, ChevronDown, ChevronLeft, ChevronRight, CircleCheck, Columns2,
  CommandCard, CornerUpLeft, FileCode, Folder, FolderOpen, GitBranch, GitMerge, Layers, Rows2, SquarePen,
  SquareTerminal, StatusDot, Tag, TriangleAlert, X,
} from '@clef/desktop-ui'
import { stepTitle, type DesktopApi, type TurnActivity, type WorkAction } from '../ports'
import { perform, useTask } from './actions'
import { saveNotes, reviewNotes, reviewPrompt, staleNotes, type Note } from './review-notes'
import { Patch, type TurnAction } from './diff'
import { t } from './language'
import { checkLabel } from './model'
import { SessionPanel } from './panel'
import { CopyCommand } from './request'
import type { SessionProps } from './session'
import { dot, MergeTag, runName } from './tree'
import './merge.css'

type Editors = Extract<FilePage['result'], { kind: 'editors.list' }>['editors']
type File = NonNullable<MergePreview['files']>[number]
type Review = Awaited<ReturnType<DesktopApi['mergeReview']>>
type Props = Pick<SessionProps, 'row' | 'view' | 'selection' | 'notices' | 'right' | 'visible'> & {
  action: TurnAction | { kind: WorkAction | 'conflict'; preview: MergePreview }
  act(action: WorkAction, preview?: MergePreview): void
  busy: boolean; message: string; close(): void; undo(): void
}

function Stats({ additions, deletions }: Pick<File, 'additions' | 'deletions'>) {
  if (additions === null) return <small>{t('二进制', 'Binary')}</small>
  return <span className="merge-stats"><span className="completed">+{additions}</span>
    {!!deletions && <span className="failed">−{deletions}</span>}</span>
}

function Branch({ name, head, source }: { name: string; head: string; source?: boolean }) {
  return <div className="merge-branch"><small>{source ? t('来源工作树', 'Source worktree') : t('目标分支', 'Target branch')}</small>
    <div className="flex"><GitBranch size={15}/><span className="stretch clip" title={name}>{name}</span>
      <code title={head}>{head.slice(0, 7)}</code></div>
  </div>
}

function quote(path: string) {
  return /^[\w./-]+$/.test(path) ? path : "'" + path.replaceAll("'", "'\\''") + "'"
}

export default function Merge({ row, view, action, selection, notices = [], right, visible, act, busy, message, close, undo }: Props) {
  const preview = 'preview' in action ? action.preview : undefined
  const turn = 'turn' in action ? view.turns.get(action.turn.turnId) ?? action.turn : view.turns.get(row.turnId)
  const impact = preview && view.decisions(row.attempt).findLast(d => d.turnId === row.turnId && d.prompt.kind === 'worktree')?.impact
  const conflict = action.kind === 'conflict'
  const discard = action.kind === 'discard'
  const { master, run } = selection ?? {}
  const [review, setReview] = useState(!preview)
  const [split, setSplit] = useState(false)
  const [index, select] = useState(0)
  const [expanded, expand] = useState(true)
  const [editors, setEditors] = useState<Editors>()
  const [data, setData] = useState<Review>()
  const [steps, setSteps] = useState<TurnActivity['steps']>([])
  const { run: work, message: error } = useTask()
  const list = useRef<HTMLDivElement>(null)
  const project = (row.projectRoot ?? row.projectId).split('/').at(-1)
  const original = (preview ? preview.files : turn?.changes?.files) ?? []
  const mixed = original.some(f => f.possible)
  const files = mixed ? original.toSorted((a, b) => Number(!!a.possible) - Number(!!b.possible)) : original
  const conflicts = data?.conflicts ?? []
  const current = conflicts[index]
  const line = useMemo(() => {
    if (!current?.patch) return
    const { rows, added, removed } = patchRows(current.patch, true)
    if (added !== 1 || removed !== 1) return
    for (const row of rows) {
      if ('left' in row && row.left?.type === 'remove' && row.left.before === row.right?.after) return row.left.before
    }
  }, [current])
  const patches = useMemo(() => data?.patch?.split(/^(?=diff --git )/m), [data])
  const [notes, setNotes] = useState(() => reviewNotes.get(row.session) ?? [])
  const sending = useTask()
  const stale = useMemo(() => patches ? staleNotes(notes, turn!.turnId, original, patches) : [], [notes, turn, original, patches])
  function update(next: Note[]) {
    setNotes(next)
    saveNotes(row.session, next)
  }
  function send() {
    return sending.run(async () => {
      const result = await window.clef.taskAction({ kind: 'resume', sessionId: row.session, attemptId: row.attempt,
        prompt: reviewPrompt(notes, stale) })
      if (result.status !== 'accepted') return result.status === 'rejected' ? result.reason : t('待核对', 'Unconfirmed')
      update((reviewNotes.get(row.session) ?? []).filter(n => !notes.includes(n)))
      close()
    })
  }
  const totals = <Stats additions={files.reduce((n, f) => n + (f.additions ?? 0), 0)}
    deletions={files.reduce((n, f) => n + (f.deletions ?? 0), 0)}/>
  const checks = turn?.checks
  const status = <span className={'merge-check ' + (checks === 'passed' ? 'completed' : checks === 'failed' ? 'failed' : '')}>
    {checks === 'passed' && <CircleCheck size={14}/>}{checkLabel(checks)}</span>
  const source = preview && <Branch name={preview.branch} head={preview.head} source/>
  const target = preview && <Branch name={preview.targetBranch} head={preview.targetHead}/>
  const conflictTag = <span className="badge failed">{t('冲突', 'Conflict')}</span>
  const commands = steps.filter(s => s.command)
  const last = commands.at(-1)
  const duration = (step: TurnActivity['steps'][number]) => step.startedAt != null && step.endedAt != null &&
    ((step.endedAt - step.startedAt) / 1000).toFixed(1) + ' s'
  useEffect(() => {
    if (!visible) return
    let active = true
    setData(undefined)
    void work(async () => {
      const value = preview ? await window.clef.mergeReview(preview) : { patch: await window.clef.diff(row.session, turn!.turnId) }
      if (active) setData(value)
    })
    return () => { active = false }
  }, [visible, turn?.changes?.diffRef, preview])
  useEffect(() => {
    if (visible && turn) return window.clef.turnActivity(turn.turnId, false, a => setSteps(a.steps))
  }, [visible, turn?.turnId])
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !document.querySelector('dialog[open], :popover-open')) close()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [close])
  function openEditor(editor: Editors[number]['id']) {
    return work(async () => {
      await perform({ kind: 'editor.open', sessionId: row.session, path: current?.path, line, editor })
    })
  }
  function show(i: number) {
    select(i)
    expand(true)
    requestAnimationFrame(() => list.current?.children[i]?.scrollIntoView({ block: 'nearest' }))
  }
  const branch = preview?.branch ?? row.branch
  const title = conflict ? t('合并冲突', 'Merge conflict') : review ? t('差异审阅', 'Review changes') :
    discard ? t('放弃合并', 'Discard merge') : t('合并预览', 'Merge preview')
  const positions = new Map((conflict ? conflicts : files).map((file, i) => [file.path, i] as const))
  return <div className="split merge-review">
    <section className="live">
      <header className="session-title">
        <div className="flex"><h1>{title}</h1>
          {conflict ? !!conflicts.length && <span className="badge failed">{conflicts.length}{t(' 处冲突', conflicts.length === 1 ? ' conflict' : ' conflicts')}</span> :
            <><span>{files.length}{t(' 个文件', files.length === 1 ? ' file' : ' files')}</span>{totals}</>}
          <span className="stretch"/>
          {review && <button aria-label={split ? t('合并视图', 'Unified') : t('分栏', 'Split')} onClick={() => setSplit(!split)}>
            {split ? <Rows2 size={16}/> : <Columns2 size={16}/>}</button>}
          <button aria-label={review ? t('关闭差异', 'Close diff') : t('关闭', 'Close')} onClick={close}><X size={17}/></button>
        </div>
        <small className="flex"><Folder size={14}/><span className="clip">{project}</span>
          {branch && <><i/><GitBranch size={14}/><span className="clip">{branch}</span></>}
          {preview && <><ArrowRight size={14}/><b className="clip">{preview.targetBranch}</b></>}
          <i/><SquareTerminal size={14}/><span className="clip">{row.provider} · {row.title}</span>
        </small>
      </header>
      <div className="merge-body" key={String(review)}>
        {preview && !review && !conflict && <>
          <div className="cf-card merge-direction">
            <div>{source}<ArrowRight/>{target}</div>
            <div>{data?.fastForward ? <><CircleCheck className="completed" size={16}/>{t('可合并，未发现冲突', 'Ready to merge. No conflicts found.')}</> :
              t('确认时将复核两个分支的提交。', 'Both branch heads will be checked again.')}
              <span className="stretch"/>{status}</div>
          </div>
          {impact && !impact.startsWith('{') && <pre className="amber">{impact}</pre>}
          {discard && <p>{t('放弃本次合并，保留工作树、分支和变更。可稍后单独清理工作树。', 'Skip this merge and keep the worktree, branch and changes. You can remove the worktree separately.')}</p>}
          {turn?.result && <div className="merge-summary">
            <div className="flex"><CornerUpLeft size={15}/><b>{master ? t('回传摘要', 'Result for master') : t('执行结果', 'Result')}</b>
              {master && <span className="clip">{master.title}</span>}<span className="stretch"/>
              {turn.providerEndedAt != null && <time>{new Date(turn.providerEndedAt).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit' })}</time>}
            </div><p>{turn.result}</p>
          </div>}
          <h2 className="flex">{t('文件差异', 'File changes')}<span className="stretch"/>
            {files.length > 0 && <button className="flex" onClick={() => { setReview(true); expand(true) }}>{t('审阅全部差异', 'Review all changes')}<ChevronRight size={13}/></button>}
          </h2>
          {!preview.files && <p>{t('引擎未提供合并文件列表。', 'Merge file list unavailable.')}</p>}
        </>}
        {conflict && data && <>
          <div className="flex conflict-heading"><TriangleAlert size={16}/>
            <b>{line ? t('两个分支修改了同一行', 'Both branches changed the same line') :
              conflicts.length ? t('两个分支修改了同一文件', 'Both branches changed the same file') : t('合并未完成', 'Merge incomplete')}</b>
            <span className="stretch"/><small>{t('已保留合并现场', 'Merge state saved')}</small>
          </div>
          <p className={conflicts.length ? 'conflict-explanation' : ''}>{conflicts.length ?
            t('合并已暂停，两个分支和未提交的改动都已保留。请对照当前分支和传入更改。', 'The merge is paused. Both branches and uncommitted changes are intact. Compare the current and incoming versions.') :
            t('没有检测到本次合并的未解决文件。请在终端检查分支和工作树状态。', 'No unmerged files detected for this merge. Check the branch and worktree status in Terminal.')}</p>
        </>}
        <div className="merge-files" ref={list}>
          {(conflict ? conflicts : files).map((file, i) => {
            const open = index === i && expanded
            const patch = 'patch' in file ? file.patch : patches?.[mixed ? original.indexOf(file) : i]
            return <section className="cf-card" key={file.path}>
              {mixed && (!i || files[i - 1].possible !== files[i].possible) &&
                <small>{files[i].possible ? t('可能混入', 'Possibly unrelated') : t('确定属于本轮', 'From this turn')}</small>}
              <button className="merge-file" aria-expanded={open} onClick={() => { select(i); expand(!open) }}>
                <FileCode size={16}/><span className="stretch clip" title={file.path}>
                  {'from' in file && file.from && file.from + ' → '}{file.path}</span>
                {open && line && <small>{t('第 ', 'Line ')}{line}{t(' 行', '')}</small>}
                {'patch' in file ? conflictTag : <Stats {...file}/>}
                {open ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}
              </button>
              {open && patch && <Patch turn={turn?.turnId ?? row.turnId} notes={notes.filter(n => !stale.includes(n))}
                save={(note, previous) => update(previous && notes.includes(previous) ? notes.map(n => n === previous ? note : n) : [...notes, note])} path={file.path} patch={patch} split={review && split} review={review}
                conflict={conflict ? preview : undefined}/>}
              {open && conflict && !patch && <p>{t('请在编辑器中查看冲突。', 'Inspect the conflict in your editor.')}</p>}
            </section>
          })}
        </div>
        {!review && !conflict && last && <CommandCard title={last.title} meta={<><span>{duration(last)}</span>
          {last.status === 'success' ? <CircleCheck className="completed" size={14}/> : <StatusDot state={last.status}/>}</>}>{last.output ?? last.error ?? last.title}</CommandCard>}
        {conflict && !!conflicts.length && <>
          {files.filter(f => !positions.has(f.path)).map(f => <div key={f.path} className="cf-card merge-auto"><CircleCheck size={15}/><span className="stretch clip">{f.path}</span>
            <small className="completed">{t('已自动合并', 'Auto-merged')}</small></div>)}
          <div className="conflict-help">
            <h3 className="flex"><SquarePen size={15}/>{t('在编辑器中解决冲突', 'Resolve in your editor')}</h3>
            <p>{t('在编辑器中解决冲突并保存，再到终端暂存文件、继续合并。', 'Resolve and save in the editor, then stage the file and continue the merge in Terminal.')}</p>
            <CopyCommand command={(row.projectRoot ? 'cd ' + quote(row.projectRoot) + ' && ' : '') +
              'git add -- ' + conflicts.map(f => quote(f.path)).join(' ') + ' && git merge --continue'}/>
          </div>
        </>}
        {!data && !error && <small>{t('正在读取差异…', 'Loading changes…')}</small>}
      </div>
      {(error || message && !conflict) && <output>{error || message}</output>}
      {review && !!notes.length && <div className="review-notes">
        {notes.map((note, i) => <div className="flex" key={i}>
          {stale.includes(note) && <strong className="amber">{t('原行已变动', 'Original line changed')}</strong>}
          <span className="clip" title={note.code}>{note.path}:{note.number} · {note.side === 'before' ? t('修改前','Before') : t('修改后','After')}</span>
          <input className="stretch" aria-label={t('编辑批注', 'Edit comment')} value={note.text}
            onChange={e => update(notes.map(n => n === note ? { ...note, text: e.target.value } : n))}/>
          <button aria-label={t('删除批注', 'Delete comment')} onClick={() => update(notes.filter(n => n !== note))}><X size={14}/></button>
        </div>)}
        {sending.message && <output>{sending.message}</output>}
      </div>}
      <footer className="flex">
        {review ? <>
          <Button tone="plain" onClick={preview ? () => setReview(false) : close}><ArrowLeft size={14}/>
            {preview ? t('返回合并预览', 'Back to merge preview') : t('返回会话', 'Back to session')}</Button>
          {'turn' in action && !action.restored && <Button tone="danger" onClick={undo}>{t('撤销本轮改动', 'Undo changes from this turn')}</Button>}
          <span className="stretch"/>
          {!!notes.length && patches && <Button tone="primary" disabled={sending.busy} onClick={send}>
            {t('发送 ' + notes.length + ' 条批注', 'Send ' + notes.length + (notes.length === 1 ? ' comment' : ' comments'))}</Button>}
          <small>{t('文件 ', 'File ')}{index + 1}{t(' / ', ' of ')}{files.length}</small>
          <button aria-label={t('上一文件', 'Previous file')} disabled={!index} onClick={() => show(index - 1)}><ChevronLeft size={15}/></button>
          <button aria-label={t('下一文件', 'Next file')} disabled={index + 1 >= files.length} onClick={() => show(index + 1)}><ChevronRight size={15}/></button>
        </> : conflict ? <>
          <Button tone="plain" onClick={close}><ArrowLeft size={14}/>{t('返回会话', 'Back to session')}</Button>
          <span className="stretch"/>
          <Button onClick={() => selection?.navigate({ panel: 'terminal' })}><SquareTerminal size={14}/>{t('打开终端', 'Open terminal')}</Button>
          {editors ? <select className="cf-button" value="" onChange={e => openEditor(e.target.value as Editors[number]['id'])}>
            <option value="" disabled>{t('选择编辑器', 'Choose an editor')}</option>
            {editors.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select> : <Button tone="primary" onClick={() => localStorage.editor ? openEditor(localStorage.editor) : work(async () => {
            const list = await window.clef.fileQuery({ kind: 'editors.list' })
            if (list.kind === 'editors.list' && list.editors.length) setEditors(list.editors)
            else return t('未检测到编辑器', 'No editor detected')
          })}><ArrowUpRight size={15}/>{t('在编辑器中打开', 'Open in editor')}</Button>}
        </> : preview && <>
          {!discard && <Button disabled={busy} tone="danger" onClick={() => act('discard')}>{t('放弃合并', 'Discard merge')}</Button>}
          <span className="stretch"/><Button disabled={busy} onClick={close}>{t('取消', 'Cancel')}</Button>
          <Button disabled={busy} tone={discard ? 'danger' : 'primary'} onClick={() => act(discard ? 'discard' : 'merge', preview)}>
            {discard ? t('确认放弃', 'Confirm discard') : <><GitMerge size={14}/>{t('合并到 ', 'Merge into ')}<span className="clip">{preview.targetBranch}</span></>}
          </Button>
        </>}
      </footer>
    </section>
    {right && selection && <SessionPanel row={row} view={view} preview fileCount={files.length} notices={notices} selection={selection}>
      <aside className="panel-body merge-panel">
        <section>
          {master && run && <>
            <small>{t('主会话', 'Master')}</small>
            <button className="panel-master" onClick={() => selection.navigate({ panel: 'master', masterSessionId: master.id, runId: run.run })}>
              <Layers size={30}/><b className="clip">{master.title}</b><ArrowUpRight size={15}/>
            </button>
            <div className="panel-row"><span className="clip">{runName(run)}</span>
              <small>{t('完成 ', '')}{run.completed}/{run.total}{t('', ' done')}</small></div>
          </>}
          <div className="flex"><StatusDot state={dot(row)}/><b className="clip stretch">{row.title}</b>
            {conflict ? conflictTag : row.merge === 'ready' && <MergeTag/>}</div>
          <small className="clip">{[row.provider, row.model].filter(Boolean).join('　·　')}</small>
        </section>
        <section>
          <div className="panel-row"><b>{t('变更文件', 'Changed files')}</b><Tag tone="count">{files.length}</Tag>{totals}</div>
          {[...Map.groupBy(files, file => file.path.slice(0, file.path.lastIndexOf('/') + 1))].map(([dir, group]) =>
            <details key={dir} open>
              <summary hidden={!dir}><ChevronRight size={13}/><FolderOpen size={14}/>{dir.slice(0, -1)}</summary>
              {group.map(file => {
                const i = positions.get(file.path) ?? -1
                return <button key={file.path} className="panel-row" disabled={i < 0} aria-current={(review || conflict) && index === i} onClick={() => show(i)}>
                  <FileCode size={14}/><span className="clip">{file.path.slice(dir.length)}</span>
                  {file.possible && <small>{t('可能混入', 'Possibly unrelated')}</small>}
                  {conflict && i >= 0 ? conflictTag : <Stats {...file}/>}
                </button>
              })}
            </details>)}
        </section>
        {preview && <section>
          <h3>{t('合并方向', 'Merge direction')}</h3>{source}{target}
        </section>}
        <section>
          <div className="panel-row"><b>{t('工作树检查', 'Worktree checks')}</b>{status}</div>
          {commands.map(step => <div className="panel-row" key={step.id}>
            {step.status === 'success' ? <CircleCheck size={14} className="completed"/> : <StatusDot state={step.status}/>}
            <span className="clip" title={stepTitle(step,t)}>{stepTitle(step,t)}</span><small>{duration(step)}</small>
          </div>)}
        </section>
      </aside>
    </SessionPanel>}
  </div>
}
