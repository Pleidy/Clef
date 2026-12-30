import { useEffect, useState } from 'react'
import {
  Activity, Archive, Box, Button, Camera, CircleAlert, Cpu, Database, Download,
  FileClock, Flag, GitBranch, HardDrive, History, Layers, Paperclip,
} from '@clef/desktop-ui'
import type { ServiceStatus, StorageUsage } from '@clef/contracts'
import type { Route, SessionRow } from '../ports'
import { perform, useTask } from './actions'
import { t } from './language'
import type { Master } from './model'
import { ActivityRow } from './home/parts'
import { Foot, Heading, SettingRow, useExpansion } from './setting-row'

declare const __PRODUCT_VERSION__:string
export function interruptedSessions(records: SessionRow[], attention: ServiceStatus['attention']) {
  const latest = new Map(records.filter(row=>!row.reused).map(row=>[row.session,row]))
  return attention.flatMap(({sessionId,turnId,reason})=>{
    const row = latest.get(sessionId)
    return row?.turnId===turnId ? [{row,reason,at:row.providerEndedAt!,field:encodeURIComponent(turnId)}] : []
  }).sort((a,b)=>b.at-a.at)
}

type Sessions = { interrupted: ReturnType<typeof interruptedSessions>; masters: Map<string, Master>; open(route: Route): void }

function Source({ row, masters }: { row: SessionRow; masters: Map<string, Master> }) {
  if (!row.masterSessionId) return <>{t('独立会话', 'Standalone')} · {(row.projectRoot ?? row.projectId).split('/').at(-1)}</>
  const master = masters.get(row.masterSessionId)
  const run = master?.runs.find(r => r.run === row.run)
  return <>{master?.title ?? row.masterSessionId} · Run {run?.number ?? row.run}</>
}

function bytes(value: number) {
  if (value >= 1e9) return (value / 1e9).toFixed(2) + ' GB'
  if (value >= 1e6) return Math.round(value / 1e6) + ' MB'
  if (value >= 1000) return Math.round(value / 1000) + ' KB'
  return value + ' B'
}

function Storage() {
  const api = window.clef
  const [discover,setDiscover]=useState(false)
  const [copies, setCopies] = useState(true)
  const [usage, set] = useState<StorageUsage>()
  const [time, stamp] = useState('')
  const { run, busy, message } = useTask()
  function measure(reclaim = false) {
    return run(async () => {
      set(await api.storage(reclaim))
      stamp(new Date().toTimeString().slice(0, 5))
    })
  }
  useEffect(() => { void measure(); void api.preferences().then(p=>{setCopies(p.masterCopies!==false);setDiscover(!!p.externalDiscovery)}) }, [])
  const items = ([
    ['worktrees', GitBranch, t('工作树', 'Worktrees')], ['outputs', Archive, t('输出归档', 'Output archives')],
    ['database', Database, t('会话数据库', 'Session database')], ['checkpoints', Flag, t('检查点', 'Checkpoints')],
    ['indexes', Layers, t('可重建缓存', 'Rebuildable cache')], ['attachments', Paperclip, t('附件', 'Attachments')],
    ['masterCopies', History, t('主会话副本','Conversation copies')],
    ['snapshots', Camera, t('快照', 'Snapshots')], ['wal', FileClock, 'WAL'], ['diagnostics', Activity, t('诊断', 'Diagnostics')],
  ] as const).map(([key, Icon, title]) => ({ key, Icon, title, size: usage?.[key] ?? 0 })).sort((a, b) => b.size - a.size)
  const total = items.reduce((sum, item) => sum + item.size, 0)
  const opacity = [1, .8, .65, .52, .42, .35, .29, .23, .17, .12]
  const label=t('保存外部主会话副本','Save external conversation copies')
  return <>
    <SettingRow id="storage" icon={<HardDrive size={17}/>} title={t('存储','Storage')}
      hint={usage?t('已用 '+bytes(total)+'，可回收 '+bytes(usage.reclaimable),bytes(total)+' used, '+bytes(usage.reclaimable)+' reclaimable'):t('统计中…','Measuring…')}>
      <Heading title={t('空间占用','Storage breakdown')}>{t('仅统计这台 Mac 上的 Clef 数据 · 上次统计于今天 ','Local Clef data only · Measured today at ')}{time}</Heading>
      <div className="setting-card storage-chart">
        <div className="storage-bar">{items.map(({size,key,title},i)=>!!size&&
          <i key={key} title={title+' · '+bytes(size)} style={{flex:size,opacity:opacity[i]}}/>)}</div>
        <div className="storage-items">{items.map(({Icon,title,size,key})=>
          <div className="pref-row" key={key}>
            <Icon size={15}/><span className="stretch clip">{title}</span>
            <small>{(total?size/total*100:0).toFixed(1)}%</small>
            <span title={size.toLocaleString()+' B'}>{bytes(size)}</span>
          </div>)}</div>
      </div>
      <Foot note={t('清理搜索索引、无引用的临时文件、过期回放缓存以及超过 7 天或超限的检查点。Git 对象由 Git 自行回收。','Clears search indexes, unused temporary files, expired replays and checkpoints older than 7 days or over the size limit. Git reclaims its own objects.')}>
        <button className="quiet" disabled={busy} onClick={()=>measure()}>{t('重新统计','Measure again')}</button>
        <button className="pref-link" disabled={busy||!usage?.reclaimable} onClick={()=>measure(true)}>{t('回收 ','Clear ')}{bytes(usage?.reclaimable??0)}</button>
      </Foot>
    </SettingRow>
    <SettingRow id="externalDiscovery" icon={<History size={17}/>} title={t('发现外部会话','Discover external chats')}
      hint={t('在 Mac 和已配对手机上显示最近未关联的 Codex、Claude 和 Antigravity 会话，手机仅可查看。','Show recent unlinked Codex, Claude and Antigravity chats on this Mac and paired phones. Read-only on phones.')}
      actions={<input type="checkbox" className="switch" aria-label={t('发现外部会话','Discover external chats')} checked={discover} disabled={busy} onChange={e=>{
        const checked=e.target.checked
        void run(async()=>setDiscover(!!(await api.preferences(undefined,undefined,undefined,checked)).externalDiscovery))
      }}/>}/>
    <SettingRow id="copies" icon={<History size={17}/>} title={label} hint={t('关闭后已有副本仍会保留','Existing copies are kept when turned off')}
      actions={<input type="checkbox" className="switch" aria-label={label} checked={copies} disabled={busy} onChange={e=>{
        const checked=e.target.checked
        void run(async()=>setCopies((await api.preferences(undefined,undefined,checked)).masterCopies!==false))
      }}/>}/>
    {message&&<output>{message}</output>}
  </>
}

function Updates({service}:{service?:ServiceStatus}){
  const api = window.clef
  const [result,set]=useState<Awaited<ReturnType<typeof api.checkUpdate>>>()
  const [time,stamp]=useState('')
  const {run,busy,message}=useTask()
  const installTask=useTask()
  const phase=service?.phase??'ready'
  const disabled=busy||installTask.busy||phase==='trial'||phase==='waiting'
  const pending=service?.pending??''
  const available=result?.state==='available'&&!disabled
  const failure=phase==='rolledBack'||phase==='rejected'
  const status={
    ready:'',
    waiting:pending?t('等待当前任务结束后更新至 ','Waiting for active tasks before updating to ')+pending:t('旧版本正在收尾','Previous version finishing up'),
    trial:t('正在试运行 ','Testing ')+pending+t(' · 暂停接收新任务',' · New tasks paused'),
    updated:t('更新成功 · 工作区已重新打开','Update installed · Workspace reopened'),
    rolledBack:t('更新失败，已恢复旧版本','Update failed. Previous version restored'),
    rejected:t('更新未安装','Update not installed'),
  }[phase]
  const note=phase==='updated'?t('无法热替换的外部客户端需要重新连接。','Reconnect external clients that cannot reload automatically.'):
    phase==='rejected'?t('请检查更新包、签名和磁盘空间。','Check the package, signature and disk space.'):undefined
  const failed=message||result?.state==='unknown'
  const hint=failed?t('检查失败，请检查网络后重试。','Check failed. Check your connection and retry.'):
    available?t('发现新版本 ','New version ')+result.latestVersion:
    result?.state==='current'?t('已是最新 · 今天 '+time+' 检查过','Up to date · Checked today at '+time):
    result?.state==='unpublished'?t('暂无已发布的版本','No release available'):status
  const install=t('选择更新包…','Choose package…')
  function choose(){
    void installTask.run(async()=>{
      try { if(await api.installUpdate())set(undefined) }
      catch(error){ return (error as Error).message }
    })
  }
  return <>
    <SettingRow id="updates" icon={<Download size={17}/>}
      title={<div className="version-info"><div className="pref-row"><b>Clef {__PRODUCT_VERSION__}</b>
        <small className={failed||failure&&!result?'failed':''} role="status">{disabled?status:hint}</small></div>
        {note&&!result&&<small>{note}</small>}</div>}
      actions={<button className="pref-link" disabled={disabled} onClick={()=>run(async()=>{
        set(await api.checkUpdate())
        stamp(new Date().toTimeString().slice(0,5))
      })}>{t('检查更新','Check for updates')}</button>}/>
    <SettingRow id="package" icon={<Box size={17}/>} title={t('安装本地更新包','Install a local update')}
      hint={installTask.message&&<span className="failed" title={installTask.message}>{installTask.message}</span>}
      actions={available?<Button tone="primary" onClick={choose}>{install}</Button>:
        <button className="pref-link" disabled={disabled} onClick={choose}>{install}</button>}/>
  </>
}

function InterruptedList({interrupted,masters,open}:Sessions) {
  const {target}=useExpansion()
  const [all,showAll]=useState(false)
  const count=interrupted.length
  const limit=8
  const more=!all && count>limit && !interrupted.slice(limit).some(item=>target==='interrupted/'+item.field)
  const labels={review:t('待核对','Review'),missingKey:t('缺少密钥','Missing key'),
    resumable:t('宿主失联，可续接','Host disconnected · Resumable'),history:t('仅可查看历史','History only')}
  return <div className="setting-card interrupted-list">
    {interrupted.slice(0,more?limit:count).map(({row,reason,at,field})=>
      <ActivityRow key={row.session} title={row.title} field={field} at={at} source={<Source row={row} masters={masters}/>}
        status={<span className={reason==='history'?undefined:'warning'}>{labels[reason]}</span>}
        open={()=>open({panel:'session',sessionId:row.session,turnId:row.turnId,runId:row.run})}/>
    )}
    {more&&<button className="pref-link" onClick={()=>showAll(true)}>{t('显示全部 '+count+' 个','Show all '+count)}</button>}
  </div>
}

export default function Maintenance({online,service,interrupted,masters,open}:Sessions & {online?:boolean;service?:ServiceStatus}){
  const {run,busy,message}=useTask()
  const [archive,set]=useState<string>()
  const privacy=t('不含消息、项目路径、环境变量或密钥','Excludes messages, project paths, environment variables and keys')
  const count=interrupted.length
  const engine=online?service:undefined
  const hint=online===undefined?t('正在连接','Connecting'):!online?t('未连接','Disconnected'):
    engine?.oldHostDraining?t('旧版本正在收尾','Previous version finishing up'):t('运行正常','Running normally')
  return <div className="setting-box maintenance">
    <Updates key={engine?.phase} service={engine}/>
    <Storage/>
    <SettingRow id="diagnostics" icon={<Cpu size={17}/>} title={t('本机引擎','Local engine')+(engine?' '+engine.version:'')}
      hint={hint+(engine?' · '+engine.tasks+t(' 个任务',' tasks'):'')}
      actions={<div className="diagnostic-export">
        <button className="pref-link" aria-describedby="diagnostic-privacy" disabled={busy} onClick={()=>run(async()=>{
          set(await perform({kind:'diagnostics.export'}))
        })}>{t('导出诊断包','Export diagnostics')}</button>
        <small role="tooltip" id="diagnostic-privacy">{privacy}</small>
      </div>}/>
    {count>0&&<SettingRow id="interrupted" icon={<CircleAlert size={17}/>}
      title={t(count+' 个会话曾中断',count+(count===1?' interrupted session':' interrupted sessions'))}>
      <InterruptedList interrupted={interrupted} masters={masters} open={open}/>
    </SettingRow>}
    {archive&&<div className="pref-row export-result"><code className="saved clip stretch">{archive}</code>
      <button className="pref-link" onClick={()=>run(async()=>{await perform({kind:'export.reveal',ref:archive})})}>{t('在访达中显示','Show in Finder')}</button></div>}
    <output>{message}</output>
  </div>
}
