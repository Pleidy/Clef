import { FileViewer, useFileViewer, type Viewer } from './file-viewer'
import { turnFile } from './turn-files'
import { PanelResizer } from './layout'
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { CircleCheck, FileCode, FolderOpen, GitBranch, Tabs, X } from '@clef/desktop-ui'
import type { DesktopNotice, TurnChanges } from '@clef/contracts'
import type { SessionRow } from '../ports'
import type { Selection } from './shell'
import { checkLabel, mergeLabel, type View } from './model'
import { MergeTag } from './tree'
import { Stats, TurnDiff } from './turn-cards'
import { t } from './language'
import type { FileLocation } from './files'
import { RunChildren, type AgentRow } from './children'
import { childrenOf } from './child-model'
import './management.css'

const Files = lazy(() => import('./files').then(m => ({ default: m.Files })))

export function SessionPanel({ viewer: shared, checkoutRoot, row, view, liveFiles, selection, preview, fileCount, children, source, file, browse, agents = [], agentId, close, focusChildren, tabChanged }: {
  agents?: AgentRow[]; agentId?: string; close?(): void; focusChildren?: number; tabChanged?(tab: string): void
  viewer?: Viewer; checkoutRoot?: string; file?: FileLocation; browse?(file?: FileLocation): void; synced?: number
  row: SessionRow; view: View; liveFiles?: TurnChanges['files']; selection: Selection; preview?: boolean; fileCount?: number; children: ReactNode; source?: ReactNode; notices: DesktopNotice[]
}) {
  const local = useFileViewer()
  const viewer = shared ?? local
  const { master, navigate } = selection
  const count = childrenOf(master).length + agents.length
  const [tab, set] = useState<string>(preview || row.merge === 'conflict' || (!count && !source) ? 'changes' : 'run')
  const page = file ? 'files' : tab
  function select(next: string) {
    viewer.select(undefined)
    if (next === 'files' && browse) return browse({})
    if (file) browse?.()
    set(next)
  }
  useEffect(() => { if (preview) set('changes') }, [preview])
  useEffect(() => { if (focusChildren) set('run') }, [focusChildren])
  useEffect(() => { if (count && !preview && row.merge !== 'conflict') set('run') }, [!!count])
  useEffect(() => { tabChanged?.(page) }, [page])
  const turn = view.turns.get(row.turnId)
  const files = turn?.changes?.files ?? liveFiles
  const unique = new Set([...view.turns.values()].flatMap(v => v.changes?.files.map(f => JSON.stringify([row.projectId, f.path])) ?? []))
  return <aside className="right-panel">
    <PanelResizer side="right"/>
    <Tabs value={page} onChange={select} items={[
      { id: 'run', label: count ? t('子会话','Child sessions') : t('详情','Details'), count: count || undefined }, { id: 'changes', label: t('变更', 'Changes'), count: fileCount ?? (view.earlier || liveFiles ? undefined : unique.size) },
      { id: 'files', label: t('文件', 'Files') }
    ]}/>
    {close && <button className="panel-close" aria-label={t('关闭右栏', 'Close panel')} onClick={close}><X size={15}/></button>}
    <FileViewer viewer={viewer}>
    {page === 'changes' && <>
      {turn && !turn.changes && liveFiles && <section className="panel-patches">
        <TurnDiff onLink={viewer.open} turn={turn} workspace={row.projectId} files={liveFiles} visible expanded/>
      </section>}
      {children}
    </>}
    {page === 'files' && <Suspense>
      <Files target={{ sessionId: row.session, turnId: file?.turnId ?? row.turnId }} row={row} file={file}
        changes={view.turns.get(file?.turnId ?? row.turnId)?.changes} openFile={viewer.open}/>
    </Suspense>}
    {page === 'run' && <div className="panel-body">
      {count ? <RunChildren key={master?.id ?? row.session} {...{ master, navigate, agents, agentId }} current={row.session}/> : <>
        <section>{t('独立会话', 'Standalone')}</section>
      {source ?? <section>
        <button className="panel-row" onClick={() => select('files')}><b>{row.branch ? t('当前工作树', 'Current worktree') : t('工作区', 'Workspace')}</b><FolderOpen size={16}/></button>
        <p className="flex"><GitBranch size={14}/><span className="clip">{row.branch ?? row.projectId}</span></p>
        {row.checks && row.checks !== 'not-run' && <div className="panel-row"><small>{t('检查', 'Checks')}</small>{row.checks === 'passed'
          ? <span className="flex completed"><CircleCheck size={14}/>{t('通过', 'Passed')}</span>
          : <span className={row.checks === 'failed' ? 'failed' : ''}>{checkLabel(row.checks)}</span>}</div>}
        {row.branch && <button className="panel-row" onClick={() => set('changes')}><small>{t('合并', 'Merge')}</small>{row.merge === 'ready' ? <MergeTag/> : <span>{mergeLabel(row.merge) ?? t('尚未合并', 'Unmerged')}</span>}</button>}
      </section>}
      {!source && !!files?.length && <section>
        <button className="panel-row" onClick={() => set('changes')}><b>{t('已修改文件', 'Changed files')}</b>
          <Stats files={files}/></button>
        {files.map(f => <button key={f.path} title={f.path} className="panel-row" onClick={() => viewer.open(turnFile(row.projectId, f.path, turn?.changes ? checkoutRoot : row.projectId).href)}>
          <FileCode size={14}/><span className="clip">{f.path.split('/').at(-1)}</span>
          {f.possible && <small>{t('可能混入', 'Possibly unrelated')}</small>}
          {f.additions === null ? <small>{t('二进制', 'Binary')}</small> : <Stats files={[f]}/>}
        </button>)}
      </section>}
      </>}
    </div>}
    </FileViewer>
  </aside>
}
