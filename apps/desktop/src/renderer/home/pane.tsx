import { ChevronRight, displayModel, Ellipsis, Layers } from '@clef/desktop-ui'
import type { SessionProps } from '../session'
import { Elapsed, Icon } from '../ui'
import type { Decision } from '@clef/contracts'
import { t } from '../language'
import type { ReactNode } from 'react'
import { status, type SessionTiming } from '../model'
import { checklistProgress, type Checklist } from '../../ports'
import { providerName, State, StopTask } from './parts'

export type PaneProgress = { turnId: string; text: string; count: number; files?: number }

export function PaneHeader({ title, open, state, children, controls }: {
  title: string; open(): void; state: ReactNode; children: ReactNode; controls?: ReactNode
}) {
  return <header className="pane-heading">
    <div className="home-line">
      {children}
      <span className="stretch"/>
      <button aria-label={t('打开会话', 'Open session')} onClick={open}>
        <svg width="15" height="15" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.2" fill="none"><path d="M9 7l5-5m-4 0h4v4M7 9l-5 5m-4 0h4v4"/></svg>
      </button>
      {controls}
    </div>
    <button className="home-line" onClick={open}>
      <b className="clip" title={title}>{title}</b>{state}
    </button>
  </header>
}

export function PaneProgressLine({ row, action, waiting, count, files, plan }: {
  row: SessionTiming; action: string; waiting?: boolean; count?: number; files?: number; plan?: Checklist
}) {
  const text = plan && checklistProgress(plan) || action
  return <div className="pane-progress">
    <span className="pane-focus" title={text}><Icon name={waiting ? 'waiting' : 'clock'}/><b className="clip">{text}</b></span>
    {row.startedAt != null && <span>{t('已用 ', 'Elapsed ')}<Elapsed row={row}/></span>}
    {count != null && <span>{count}{t(' 项操作', count === 1 ? ' action' : ' actions')}</span>}
    {files != null && <span>{t('改动 ', 'Changed ')}{files}{t(' 个文件', files === 1 ? ' file' : ' files')}</span>}
  </div>
}

export function PaneHeading({ row, selection, open, tool, progress, pending, runningChildren, plan }: Pick<SessionProps, 'row' | 'selection' | 'open' | 'tool'> & {
  progress?: PaneProgress; pending?: Decision; runningChildren: number; plan?: Checklist
}) {
  const prompt = pending?.prompt
  const waiting = prompt?.kind === 'approval' ? t('等你批准','Approval needed') :
    prompt ? t('等你回答','Reply needed') : undefined
  const master = selection?.master
  const main = master?.id === row.session
  const run = master?.runs.find(r => r.run === row.run)
  const children = runningChildren > 0 && status(row.state) !== 'running' ? t('等待子会话','Waiting for children') : undefined
  const action = waiting || children || progress?.text || t('正在处理','Working')
  return <><PaneHeader title={main ? master.title : row.title} open={() => open(row.run, row.session)}
    state={waiting ? <span className="home-state waiting pill">{waiting}</span> : <State state={children ? 'running' : status(row.state)} badge/>}
    controls={<>
      {status(row.state) === 'running' && <StopTask row={row}/>}
      <button aria-label={t('会话管理', 'Manage')} onClick={() => tool!('manage')}><Ellipsis size={16}/></button>
    </>}>
    <button className="home-path" disabled={!master || main} onClick={() => selection!.navigate({ panel: 'master', masterSessionId: master!.id, runId: row.run })}>
      <Layers size={14}/><span className="clip">{main ? providerName(row.provider) : master?.title ?? t('独立会话', 'Standalone')}</span>
      {run && <><ChevronRight size={12}/>Run {run.number}</>}
    </button>
  </PaneHeader>
  <PaneProgressLine row={row} action={action} waiting={!!waiting} count={progress?.count} files={progress?.files}
    plan={waiting || children ? undefined : plan}/></>
}

export function PaneModel({ provider, model }: Pick<SessionProps['row'], 'provider' | 'model'>) {
  const label = [providerName(provider), model && displayModel(model)].filter(Boolean).join(' · ')
  return <small className="pane-model clip" title={label}>{label}</small>
}
