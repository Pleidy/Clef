import { ChevronRight, displayModel, Ellipsis, Layers } from '@clef/desktop-ui'
import type { SessionProps } from '../session'
import { t } from '../language'
import { status } from '../model'
import { providerName, State, StopTask } from './parts'

export function PaneHeading({ row, selection, open, tool }: Pick<SessionProps, 'row' | 'selection' | 'open' | 'tool'>) {
  const master = selection?.master
  const run = master?.runs.find(r => r.run === row.run)
  return <header className="pane-heading">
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
      <b className="clip" title={row.title}>{row.title}</b><State state={status(row.state)} badge/>
    </button>
  </header>
}

export function PaneModel({ provider, model }: Pick<SessionProps['row'], 'provider' | 'model'>) {
  const label = [providerName(provider), model && displayModel(model)].filter(Boolean).join(' · ')
  return <small className="pane-model clip" title={label}>{label}</small>
}
