import { FileViewer, useFileViewer } from './file-viewer'
import { PanelResizer } from './layout'
import { Acknowledgement } from './Acknowledgement'
import { attentionFor, reminderId } from '@clef/contracts'
import { lazy, Suspense, useState } from 'react'
import { ArrowUpRight, Button, CircleCheck, FileCode, GitBranch, GitMerge, Inbox, SquareTerminal, StatusDot, Tabs, Tag } from '@clef/desktop-ui'
import type { DesktopNotice, MergePreview, TurnChanges } from '@clef/contracts'
import { noticeRoute, type SessionRow, type TaskInfo } from '../ports'
import { t, summary as cleanSummary } from './language'
import { checkLabel, turnStatus, mergeLabel, status, type Master, type TreeRun } from './model'
import { dot, MergeTag, sessionRoute } from './tree'
import { Icon, showDialog } from './ui'
import { dependencies, project, stateName, time, tokens, useInfo, type Need, type RunNode, type RunFiles, type runUsage } from './master-run'
import type { Selection } from './shell'
import { childrenOf } from './child-model'
import { Descendants } from './subagents'
import { RunChildren } from './children'
import './management.css'

const Files = lazy(() => import('./files').then(m => ({ default: m.Files })))
type Navigate = Selection['navigate']
type File = TurnChanges['files'][number]

function ReplyIcon() {
  return <svg width="15" height="15" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeLinecap="round" strokeLinejoin="round">
    <path d="m9 4-6 6 6 6m-6-6h12q5 0 5 5v6"/>
  </svg>
}

function Changes({ files }: { files: File[] }) {
  const added = files.reduce((n, f) => n + (f.additions ?? 0), 0)
  const removed = files.reduce((n, f) => n + (f.deletions ?? 0), 0)
  return <span className="m-line m-edits">{added > 0 && <span className="completed">+{added}</span>}
    {removed > 0 && <span className="failed">−{removed}</span>}</span>
}

function FileRows({ files }: { files?: File[] }) {
  return files?.map(file => <span className="m-line m-file" key={file.path}>
    <FileCode size={14}/><span className="clip stretch" title={file.path}>{file.path.split('/').at(-1)}</span><Changes files={[file]}/>
  </span>)
}

export function Summary({ row, notices, visible = false, detail }: {
  row: SessionRow; notices: DesktopNotice[]; visible?: boolean; detail?: TaskInfo
}) {
  const notice = notices.find(n => n.turnId === row.turnId && ['completed', 'failed'].includes(n.delivery.payload.kind))
  const info = useInfo(row, visible && !detail)
  const text = notice?.delivery.summary ?? (detail ?? info.detail)?.info.turns.find(t => t.turnId === row.turnId)?.outcome?.summary ?? row.failure
  return text && <span title={text} className="m-summary">{row.checks && (detail || info.detail) &&
    <b>{checkLabel(turnStatus(row, detail ?? info.detail).status, true)} · </b>}{cleanSummary(text)}</span>
}

export function Results({ results, source, navigate, visible, notices }: {
  results: SessionRow[]; source?: string; navigate: Navigate; visible: boolean; notices: DesktopNotice[]
}) {
  return <section className="master-results">
    <h3 className="m-line"><ReplyIcon/>{source ? t('回传至 ', 'Results sent to ') + source : t('回传记录', 'Results')}</h3>
    {results.map(row => <button className="m-line" key={row.turnId} onClick={() => navigate({ ...sessionRoute(row), turnId: row.turnId })}>
      <span className={dot(row)}>{row.state === 'failed' ? <Icon name="failed"/> : <CircleCheck size={15}/>}</span>
      <span className="stretch">
        <span className="m-line"><b>{row.title}</b>{row.providerEndedAt !== undefined && <time>{time(row.providerEndedAt)}</time>}</span>
        <Summary {...{ row, notices, visible }}/>
      </span>
    </button>)}
  </section>
}

function Needs({ items, navigate }: { items: Need[]; navigate: Navigate }) {
  return <section>
    <h3 className="m-line">{t('待你处理', 'Needs you')}<Tag tone="count">{items.length}</Tag><span className="stretch"/><Inbox size={16}/></h3>
    {items.map(({ row, notice, merge, preview }) => {
      const decision = notice?.decision
      const approval = decision?.prompt.kind === 'approval'
      const failed = row.state === 'failed'
      const prompt = !merge && decision?.prompt.text
      const files = preview?.files
      const summary = merge && files ? row.provider + t(' 修改了 ' + files.length + ' 个文件', ' changed ' + files.length + (files.length === 1 ? ' file' : ' files')) +
        (row.checks ? ' · ' + checkLabel(row.checks) : '') : failed ? row.failure : decision?.impact !== prompt && decision?.impact
      const route = notice ? { ...noticeRoute(notice), runId: row.run } : { ...sessionRoute(row), turnId: row.turnId, preview: merge }
      return <div key={notice?.delivery.resultId ?? row.session}><button className="m-need" onClick={() => navigate(route)}>
        <span className="m-line"><StatusDot state={dot(row)}/><b className="clip stretch">{row.title}</b>
          {merge ? <MergeTag/> : failed ? <Tag>{t('失败', 'Failed')}</Tag> :
            <Tag tone="amber">{approval ? t('待审批', 'Approval') : decision ? t('提问', 'Question') :
              row.state === 'unknown' ? t('待核对', 'Review') : stateName(status(row.state))}</Tag>}
        </span>
        {summary && <span title={summary} className="m-description">{cleanSummary(summary)}</span>}
        {prompt && <span className={approval ? 'm-prompt cf-mono' : 'm-prompt'}>{prompt}</span>}
        <span className="m-line">{merge ? t('预览合并', 'Preview merge') : approval ? t('查看审批', 'Review request') :
          failed ? t('查看失败详情', 'Inspect failure') : decision ? t('回答提问', 'Answer question') : t('查看会话', 'Open session')}<ArrowUpRight size={13}/></span>
      </button><Acknowledgement id={decision ? reminderId(decision) : attentionFor(row).key}/></div>
    })}
  </section>
}

function Selected({ node: { row, before, done }, navigate, visible }: { node: RunNode; navigate: Navigate; visible: boolean }) {
  const { detail } = useInfo(row, visible)
  const input = detail?.info.turns.find(t => t.turnId === row.turnId)?.input
  const waiting = before.filter(r => r.state !== 'completed').map(r => r.title)
  return <>
    <section>
      <button className="m-wide" onClick={() => navigate(sessionRoute(row))}>
        <h3 className="m-line">{t('已选子会话', 'Selected child')}<span className="stretch"/><ArrowUpRight size={15}/></h3>
        <span className="m-line m-provider"><SquareTerminal size={30}/><b className="stretch clip">{row.title}</b>
          <span className={'m-state ' + dot(row)}><StatusDot state={dot(row)}/>{row.checks && detail ? checkLabel(turnStatus(row, detail).status, true) : stateName(status(row.state))}</span></span>
      </button>
      {input && <p className="m-summary">{input}</p>}
      <div className="panel-row"><small>{t('执行端', 'Executor')}</small><span className="clip">{row.provider}</span></div>
      <div className="panel-row"><small>{t('模型', 'Model')}</small><span className="clip">{row.model ?? '—'}</span></div>
      <div className="panel-row"><small>{t('工作区', 'Workspace')}</small><span className="m-line"><Icon name="folder" size={14}/>{project(row)}</span></div>
    </section>
    <Descendants {...{row,visible,navigate}}/>
    {!!before.length && <section>
      <h3 className="m-line">{t('前置子会话', 'Prerequisites')}<Tag tone="count">{before.length}</Tag>
        <span className="stretch"/><small>{done}/{before.length}</small></h3>
      {before.map(r => <button className="panel-row" key={r.session} onClick={() => navigate(sessionRoute(r))}>
        <StatusDot state={dot(r)}/><b className="clip">{r.title}</b><small>{stateName(status(r.state))}</small>
      </button>)}
      {!!waiting.length && <span className="m-description">{t('还需等待' + waiting.join('、') + '完成。', 'Waiting for ' + waiting.join(', ') + '.')}</span>}
    </section>}
  </>
}

function MergeAll({ merges, run, navigate, files: changes }: { merges: Need[]; files: RunFiles; run: TreeRun; navigate: Navigate }) {
  const [plan, setPlan] = useState<{ rows: SessionRow[]; preview: MergePreview }>()
  const [message, report] = useState('')
  const [busy, setBusy] = useState(false)
  const targets = [...new Set(merges.map(m => m.preview?.targetBranch).filter(Boolean))]
  const files = merges.flatMap(m => changes.get(m.row.turnId) ?? [])
  const other = run.rows.filter(r => changes.get(r.turnId)?.length && !merges.some(m => m.row === r))
  const noEdits = run.rows.filter(r => changes.get(r.turnId)?.length === 0)
  const checks = run.rows.map(r => r.checks)
  const result = checks.includes('failed') ? 'failed' : checks.every(c => c === 'passed') ? 'passed' : undefined
  // Merging advances the target head. Get the exact preview for each confirmation in dependency order.
  async function advance(rows: SessionRow[], preview?: MergePreview) {
    setBusy(true)
    report('')
    try {
      if (preview) {
        const reply = await window.clef.worktree(rows[0].session, 'merge', preview)
        setPlan(undefined)
        if (reply.state !== 'merged') {
          report(mergeLabel(reply.state) ?? reply.summary ?? reply.state)
          return
        }
        rows = rows.slice(1)
      }
      if (!rows.length) return report(t('已全部合并', 'All merged'))
      const reply = await window.clef.worktree(rows[0].session, 'merge')
      if (reply.preview) setPlan({ rows, preview: reply.preview })
      else report(reply.summary ?? reply.state)
    } catch { report(t('未收到引擎回执', 'No receipt from engine')) }
    finally { setBusy(false) }
  }
  const order = dependencies(run.rows).filter(n => merges.some(m => m.row === n.row)).sort((a, b) => a.level - b.level)
  return <div className="panel-body m-merge">
    <section>
      <h3 className="m-line">{t('全部合并', 'Merge all')}<Tag tone="count">{merges.length}</Tag></h3>
      {!!targets.length && <div className="panel-row"><small>{t('目标分支', 'Target branch')}</small>
        <span className="m-line clip"><GitBranch size={14}/>{targets.join(', ')}</span></div>}
      {!!merges.length && merges.every(m => changes.has(m.row.turnId)) && <div className="panel-row">
        <small>{t('文件变更', files.length + ' files changed')}</small>
        <span className="m-line">{t(files.length + ' 个文件', '')}<Changes files={files}/></span>
      </div>}
      {!!result && <div className="panel-row"><small>{t('Run 检查', 'Run checks')}</small>
        <span className={'m-line ' + (result === 'passed' ? 'completed' : 'failed')}><Icon name={result === 'passed' ? 'completed' : 'failed'} size={14}/>{checkLabel(result)}</span></div>}
    </section>
    <section>
      <h3 className="m-line">{t('待合并工作树', 'Pending worktrees')}<span className="stretch"/><GitMerge size={16}/></h3>
      {merges.map(({ row }) => <button className="m-wide" key={row.turnId} onClick={() => navigate({ ...sessionRoute(row), turnId: row.turnId, preview: true })}>
        <span className="m-line">{row.checks === 'passed' ? <CircleCheck className="completed" size={14}/> : <StatusDot state={dot(row)}/>}
          <b className="clip stretch">{row.title}</b><Changes files={changes.get(row.turnId) ?? []}/></span>
        <span className="m-line m-branch"><GitBranch size={13}/><span className="clip">{row.branch}</span></span>
        <FileRows files={changes.get(row.turnId)}/>
      </button>)}
      {!merges.length && <p className="m-description">{t('暂无待合并工作树', 'No pending worktrees')}</p>}
    </section>
    {(!!merges.length || !!noEdits.length || message) && <section>
      {!!merges.length && <Button tone="primary" disabled={busy} onClick={() => advance(order.map(n => n.row))}>
        <GitMerge size={15}/>{t('预览全部合并', 'Preview all merges')}</Button>}
      {noEdits.map(r => <p key={r.turnId} className="m-description">{t('「' + r.title + '」没有文件变更。', r.title + ' has no file changes.')}</p>)}
      {message && <p role="status">{message}</p>}
    </section>}
    {!!other.length && <section>
      <h3>{t('文件变更', 'File changes')}</h3>
      {other.map(row => <button className="m-wide" key={row.turnId} onClick={() => navigate({ ...sessionRoute(row), turnId: row.turnId })}>
        <b>{row.title}</b><FileRows files={changes.get(row.turnId)}/>
      </button>)}
    </section>}
    {plan && <dialog ref={showDialog} className="m-merge-dialog" onCancel={() => setPlan(undefined)}>
      <h2>{t('合并预览', 'Merge preview')} · {plan.rows[0].title}</h2>
      <p>{plan.preview.branch} ({plan.preview.head.slice(0, 9)}) → {plan.preview.targetBranch} ({plan.preview.targetHead.slice(0, 9)})</p>
      <FileRows files={plan.preview.files}/>
      <div className="m-line"><Button disabled={busy} onClick={() => setPlan(undefined)}>{t('取消', 'Cancel')}</Button>
        <Button tone="primary" disabled={busy} onClick={() => advance(plan.rows, plan.preview)}>
          {t('确认合并到 ', 'Merge into ') + plan.preview.targetBranch}</Button></div>
    </dialog>}
  </div>
}

export function MasterPanel({ page, setPage, master, source, start, root, run, usage, files, requests, merges, visible, navigate, notices, latest, selected }: {
  page: string; setPage(id: string): void; master: Master; source?: string; start?: number; root: SessionRow; run: TreeRun
  usage: ReturnType<typeof runUsage>; files: RunFiles; requests: Need[]; merges: Need[]; visible: boolean; navigate: Navigate
  notices: DesktopNotice[]; latest?: SessionRow; selected?: RunNode
}) {
  const viewer = useFileViewer()
  const count = new Set([...files.values()].flatMap(list => list.map(f => f.path))).size
  const target = selected?.row ?? root
  const list = selected ? requests.filter(n => n.row === selected.row || selected.before.includes(n.row)) : requests.filter(n => n.notice?.decision)
  const id = master.id
  return <aside className="right-panel master-panel">
    <PanelResizer side="right"/>
    <Tabs value={page} onChange={page => { viewer.select(undefined); setPage(page) }} items={[
      { id: 'run', label: t('子会话', 'Child sessions'), count: childrenOf(master).length }, { id: 'changes', label: t('变更', 'Changes'), count: count || undefined },
      { id: 'files', label: t('文件', 'Files') }
    ]}/>
    <FileViewer viewer={viewer}>
    {page === 'files' && <div className="panel-body management"><Suspense>
      <Files openFile={viewer.open} key={target.turnId} row={target} target={{ sessionId: target.session, turnId: target.turnId }}/>
    </Suspense></div>}
    {page === 'changes' && <MergeAll {...{ run, merges, navigate, files }}/>}
    {page === 'run' && <div className="panel-body" key={selected?.row.session}>
      {!!list.length && <Needs items={list} navigate={navigate}/>}
      {!selected && <RunChildren key={master.id} {...{ master, navigate }}/>}
      {selected ? <Selected node={selected} {...{ navigate, visible }}/> : <details className="batch-info"><summary>{t('批次信息与用量','Run details and usage')}</summary>{!master.row && <section>
        <h3>{t('外部主会话', 'External master')}</h3>
        {source && <div className="m-line m-provider"><ArrowUpRight size={30}/><b>{source}</b></div>}
        <div className="panel-row"><small>{t('项目', 'Project')}</small><span className="m-line"><Icon name="folder" size={14}/>{project(root)}</span></div>
        <div className="panel-row"><small>{t('主会话 ID', 'Master ID')}</small><code title={id}>{id.length > 14 ? id.slice(0, 8) + '…' + id.slice(-4) : id}</code></div>
        {start !== undefined && <div className="panel-row"><small>{t('开始时间', 'Started')}</small><span>{time(start)}</span></div>}
      </section>}

      {!selected && master.row && latest && <section>
        <button className="m-wide m-latest" onClick={() => navigate({ ...sessionRoute(latest), turnId: latest.turnId })}>
          <h3 className="m-line">{t('最近回传', 'Latest result')}<span className="stretch"/><ArrowUpRight size={15}/></h3>
          <span className="m-line"><ReplyIcon/><b className="clip stretch">{latest.title}</b>
            {latest.providerEndedAt !== undefined && <time>{time(latest.providerEndedAt)}</time>}</span>
          <Summary key={latest.turnId} row={latest} {...{ notices, visible }}/>
          {latest.branch && <span className="m-line m-branch"><GitBranch size={13}/><span className="clip">{latest.branch}</span></span>}
          <FileRows files={files.get(latest.turnId)}/>
        </button>
      </section>}
      {!selected && usage.total && <section>
        <h3>{t('Run 用量', 'Run usage')}</h3>
        <div className="panel-row"><small>{t('累计用量', 'Total')}</small><span>{usage.total}</span></div>
        {Array.from(usage.byProvider, ([id, count]) => <div className="panel-row" key={id}>
          <small className="clip">{id}</small><span>{tokens(count)}</span>
        </div>)}
      </section>}
      </details>}
    </div>}
    </FileViewer>
  </aside>
}
