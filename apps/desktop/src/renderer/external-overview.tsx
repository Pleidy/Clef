import { useRef } from 'react'
import type { DesktopNotice } from '@clef/contracts'
import type { Route, SessionRow, TaskInfo } from '../ports'
import { Child } from './children'
import { t } from './language'
import { Summary } from './master-panel'
import { stateName, time, useRunFiles } from './master-run'
import { useNoted } from './list-sync'
import { childNoted, childState } from './child-model'
import { Virtual } from './ui'

export function executionCounts(rows: SessionRow[], noted: readonly string[] = []) {
  const counts = { running: 0, waiting: 0, completed: 0, failed: 0, stopped: 0 }
  for (const row of rows) {
    const state = childState(row)
    if (state !== 'waiting' || !childNoted(row,noted)) counts[state]++
  }
  return counts
}

function start(row: SessionRow) {
  return row.startedAt ?? row.createdAt ?? row.updatedAt
}

function Details({ row, notices, visible, detail }: {
  row: SessionRow; notices: DesktopNotice[]; visible: boolean; detail?: TaskInfo
}) {
  const prompt = notices.find(n => n.turnId === row.turnId && n.decision?.state.status === 'pending')?.decision?.prompt
  const merges = prompt?.kind === 'worktree' ? [{ row, preview: prompt.preview }] : []
  const files = useRunFiles([row], merges, visible).get(row.turnId)
  const state = childState(row)
  const at = start(row)
  return <span className="ext-details">
    <span className="flex">
      <b className={state}>{state === 'waiting' ? t('待处理', 'Pending') : stateName(state)}</b>
      {at != null && <time>{time(at)}</time>}
      <span className="stretch"/>
      {t('当前轮文件变更', 'Files changed this turn')} {files?.length ?? '—'}
    </span>
    {prompt && <span className="waiting clip">{prompt.kind === 'approval' ? t('待审批', 'Approval') :
      prompt.kind === 'worktree' ? t('待合并', 'Merge') : t('待回答', 'Question')} · {prompt.text}</span>}
    <Summary {...{ row, notices, detail }}/>
  </span>
}

export function ExternalOverview({ rows, notices, visible, navigate }: {
  rows: SessionRow[]; notices: DesktopNotice[]; visible: boolean; navigate(route: Route): void
}) {
  const position = useRef({})
  const counts = executionCounts(rows, useNoted())
  const items = rows.toSorted((a, b) => (start(b) ?? 0) - (start(a) ?? 0)).map(row => ({
    key: row.session, height: 120,
    content: <Child row={row} navigate={navigate}>{(inView, detail) =>
      <Details {...{ row, notices, detail }} visible={visible && inView}/>}
    </Child>,
  }))
  return <>
    <h3>{t('派出的任务', 'Dispatched tasks')}</h3>
    <div className="ext-counts flex">
      <span>{t('总计', 'Total')} {rows.length}</span>
      <span className="running">{stateName('running')} {counts.running}</span>
      <span className="waiting">{t('待处理', 'Pending')} {counts.waiting}</span>
      <span className="completed">{stateName('completed')} {counts.completed}</span>
      <span className="failed">{stateName('failed')} {counts.failed}</span>
      <span className="stopped">{stateName('stopped')} {counts.stopped}</span>
    </div>
    <Virtual className="timeline ext-overview" items={items} position={position.current}/>
  </>
}
