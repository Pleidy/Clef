import { ChevronRight, displayModel, Ellipsis, Layers } from '@clef/desktop-ui'
import type { SessionProps } from '../session'
import { Elapsed, Icon } from '../ui'
import type { Decision } from '@clef/contracts'
import { t } from '../language'
import { ChecklistRows } from '../checklist'
import type { Checklist } from '@clef/provider-admin/turns'
import { requestText } from '../../ports'
import { status } from '../model'
import { providerName, State, StopTask } from './parts'

export type PaneProgress = { turnId: string; text: string; count: number; files?: number; plan?: Checklist }

export function PaneHeading({ row, selection, open, tool, progress, pending }: Pick<SessionProps, 'row' | 'selection' | 'open' | 'tool'> & {
  progress?: PaneProgress; pending?: Decision
}) {
  const prompt = pending?.prompt
  const waiting = prompt?.kind === 'approval' ? t('等你批准','Approval needed') :
    prompt ? t('等你回答','Reply needed') : undefined
  const action = progress?.plan ? progress.text : pending ? requestText(pending) : progress?.text ?? t('正在处理','Working')
  const master = selection?.master
  const run = master?.runs.find(r => r.run === row.run)
  return <><header className="pane-heading">
    <div className="home-line">
      <button className="home-path" disabled={!master} onClick={() => selection!.navigate({ panel: 'master', masterSessionId: master!.id, runId: row.run })}>
        <Layers size={14}/><span className="clip">{master?.title ?? t('独立会话', 'Standalone')}</span>
        {run && <><ChevronRight size={12}/>Run {run.number}</>}
      </button>
      <span className="stretch"/>
      <button aria-label={t('打开会话', 'Open session')} onClick={() => open(row.run, row.session)}>
        <svg width="15" height="15" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.2" fill="none"><path d="M9 7l5-5m-4 0h4v4M7 9l-5 5m0-4v4h4"/></svg>
      </button>
      {status(row.state) === 'running' && <StopTask row={row}/>}
      <button aria-label={t('会话管理', 'Manage')} onClick={() => tool!('manage')}><Ellipsis size={16}/></button>
    </div>
    <button className="home-line" onClick={() => open(row.run, row.session)}>
      <b className="clip" title={row.title}>{row.title}</b>{waiting ? <span className="home-state waiting pill">{waiting}</span> : <State state={status(row.state)} badge/>}
    </button>
  </header>
  <div className="pane-progress">
    {progress?.plan ? <details className="pane-focus">
      <summary title={action}><Icon name={waiting ? 'waiting' : 'clock'}/><b className="clip">{action}</b><ChevronRight size={13}/></summary>
      <ChecklistRows steps={progress.plan.steps}/>
    </details> : <span className="pane-focus" title={action}><Icon name={waiting ? 'waiting' : 'clock'}/><b className="clip">{action}</b></span>}
    {row.startedAt != null && <span>{t('已用 ', 'Elapsed ')}<Elapsed row={row}/></span>}
    {progress && <span>{progress.count}{t(' 项操作', progress.count === 1 ? ' action' : ' actions')}</span>}
    {progress?.files != null && <span>{t('改动 ', 'Changed ')}{progress.files}{t(' 个文件', progress.files === 1 ? ' file' : ' files')}</span>}
  </div></>
}

export function PaneModel({ provider, model }: Pick<SessionProps['row'], 'provider' | 'model'>) {
  const label = [providerName(provider), model && displayModel(model)].filter(Boolean).join(' · ')
  return <small className="pane-model clip" title={label}>{label}</small>
}
