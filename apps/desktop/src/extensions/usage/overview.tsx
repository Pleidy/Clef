import type { RendererExtension } from '../renderer'
import { providerName } from '../../renderer/home/parts'
import { t } from '../../renderer/language'
import { quotaSummary, resetLabel, windowLabel } from './quotas'
import { useMetrics, readMetrics } from './monitor'
import type { NativeStats } from './types'
import './overview.css'

function* records(data?:NativeStats){
  for(const [day,sources] of Object.entries(data?.daily??{})){
    const at=new Date(day+'T12:00:00').getTime()
    for(const [id,total] of Object.entries(sources)){
      const routeId=id==='Codex'?'codex':id==='Claude Code'?'claude':id
      yield {at,routeId,...total}
    }
  }
}

export const useOverview:NonNullable<RendererExtension['useOverview']>=(enabled,visible,report,navigate)=>{
  const metrics=useMetrics(enabled&&visible)
  if(!enabled)return
  const quotas=metrics?.quotas??report?.quotas
  return {
    title:t('用量与配额','Usage & quotas'),
    label:metrics?.data.busy?t('正在索引…','Indexing…'):metrics?.settings.all?t('含本机记录','Incl. local'):'Clef',
    records:records(metrics?.data),
    refresh(){void readMetrics({action:'reload'})},
    quotas:<section>
      <div className="home-line usage-label">
        <svg viewBox="0 0 24 24"><path d="M3 18a10 10 0 1 1 18 0H3ZM12 14l5-6"/><circle cx="12" cy="14" r="1"/></svg>
        {t('配额窗口', 'Quota windows')}<small>{t('剩余', 'Remaining')}</small>
      </div>
      {quotas?.map(q => {
        const info=quotaSummary(q,Date.now())
        const stale=q.stale||info.minutes===0
        const {remaining,minutes}=stale?{remaining:null,minutes:null}:info
        return <div className="usage-meter" key={JSON.stringify([q.routeId, q.family, q.window])} data-stale={stale} title={t('更新于 ','Updated ')+new Date(q.updatedAt).toLocaleString()}
          data-low={remaining !== null && remaining <= 30} data-provider={q.family}>
          <div className="home-line">
            <span title={q.routeId}>{providerName(q.family)}</span>
            <span className="quota-window">{windowLabel(q.window, t)}</span>
            <b>{remaining === null ? '—' : remaining + '%'}</b>
          </div>
          <div className="quota-detail">
            <div className="quota-track">{remaining !== null && <i style={{ width: remaining + '%' }}/>}</div>
            {stale&&<time>{t('已过期，待更新','Expired')}</time>}
            {minutes !== null && <time>{resetLabel(minutes, t)}</time>}
          </div>
        </div>
      })}
      {quotas?.length === 0 && <div className="quota-empty">{t('等待执行端上报额度', 'Waiting for quota reports')}
        <button onClick={() => navigate({ panel: 'settings', settingsPage: 'usage' })}>{t('设置 → 用量与额度', 'Settings → Usage & quotas')}</button>
      </div>}
    </section>,
  }
}
