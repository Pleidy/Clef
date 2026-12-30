import { useEffect, useState } from 'react'
import type { AdminResult, Driver } from '@clef/contracts'
import { admin, useTask } from './actions'
import { Box, Button, Sparkles, SquareTerminal, Undo2 } from '@clef/desktop-ui'
import { names } from './models'
import { Cell, Foot, Heading, SettingRow, useExpansion } from './setting-row'
import type { useProviders } from './onboarding'
import Triggers from './triggers'
import { IntegrationUpdates } from './integration-updates'
import { t } from './language'
import './settings-pages.css'

type Preview = Extract<AdminResult, { kind: 'preview' }> & { driver: Driver; enabled: boolean }

export default function Integrations({health}:{health:ReturnType<typeof useProviders>['health']}) {
  const {row,show}=useExpansion()
  const [targets, set] = useState<Extract<AdminResult, { kind: 'integrations' }>['targets']>([])
  const [preview, setPreview] = useState<Preview>()
  const [undo, setUndo] = useState<Record<string, string>>(() => JSON.parse(localStorage.integrationUndo ?? '{}'))
  const { busy, message, run } = useTask()
  async function refresh() { set((await admin({ kind: 'integrations' }, 'integrations')).targets) }
  useEffect(() => { void run(refresh) }, [])
  function remember(driver: Driver, id?: string | null) {
    const next = { ...undo }
    if (id) next[driver] = id
    else delete next[driver]
    localStorage.integrationUndo = JSON.stringify(next)
    setUndo(next)
  }
  const labels = { add: t('新增', 'Add'), remove: t('移除', 'Remove'), conflict: t('冲突', 'Conflict'), unchanged: t('不变', 'Unchanged') }
  const entries: Record<string, string> = { mcp: 'MCP', skill: t('技能', 'Skill'), statusLine: t('状态栏', 'Status line'), extension: t('扩展', 'Extension') }
  const missing=targets.filter(p=>health[p.driver]?.installed===false)
  const selected=targets.find(p=>row==='connect-'+p.driver)
  useEffect(()=>{
    setPreview(undefined)
    if(!selected)return
    const {driver,mcp}=selected
    void run(async()=>setPreview({...await admin({kind:'preview',driver,enabled:!mcp},'preview'),driver,enabled:!mcp}))
  },[row,selected?.driver])
  return <>
    <IntegrationUpdates targets={targets} busy={busy} run={run} refresh={refresh}/>
    <Heading title={t('外部主控助手','External assistant')}/>
    <div className="setting-box"><SettingRow id="assistant" icon={<Sparkles size={17}/>} title={t('Gemini 桌面端','Gemini desktop')} hint={t('本地 MCP','Local MCP')}>
      <Gemini/>
    </SettingRow></div>
    <Heading title={t('执行端接入 Clef','Connect providers to Clef')}/>
    <div className="setting-box">
      {targets.filter(p=>health[p.driver]?.installed!==false).map(({driver,mcp,...features})=>{
        const active=Object.entries({mcp,...features}).filter(([,on])=>on).map(([key])=>entries[key])
        const id='connect-'+driver
        return <SettingRow key={driver} id={id} title={names[driver]} icon={<SquareTerminal size={17}/>}
          hint={active.length?active.join(t('、',', ')):t('未接入','Not connected')}
          actions={<>
            {undo[driver]&&<button className="quiet" disabled={busy} onClick={()=>run(async()=>{
              await admin({kind:'undo',transactionId:undo[driver]},'applied')
              remember(driver)
              if(row===id)show()
              await refresh()
              return t('已撤销变更。','Changes undone.')
            })}><Undo2 size={14}/>{t('撤销变更','Undo changes')}</button>}
            <button className="pref-link" disabled={busy} aria-expanded={row===id} onClick={()=>show(row===id?undefined:id)}>
              {mcp?t('移除','Remove'):t('接入','Connect')}</button>
          </>}
          detail={preview?.driver===driver&&<>
            <Heading title={mcp?t('移除预览','Preview removal'):t('接入预览','Preview setup')}/>
            <div className="setting-card mcp-preview">
              <div className="setting-cells pair">{preview.changes.map(c=>
                <Cell key={c.path+c.entry} label={labels[c.action]+(c.entry==='mcp'?' ':t('',' '))+entries[c.entry]}><span className="clip" title={c.path}>{c.path}</span></Cell>)}</div>
              <Foot note={preview.changes.some(c=>c.action==='conflict')?t('冲突项将保留原文件。','Conflicting files will be preserved.'):
                t('应用后，重新打开执行端生效。','Restart the provider after applying changes.')}>
                <Button onClick={()=>show()}>{t('取消','Cancel')}</Button>
                <Button tone="primary" disabled={busy} onClick={()=>run(async()=>{
                  const result=await admin({kind:'apply',driver,enabled:preview.enabled,revision:preview.revision},'applied')
                  if(result.transactionId)remember(driver,result.transactionId)
                  show()
                  await refresh()
                  return result.transactionId?t('已应用，请重新打开执行端。','Applied. Restart the provider.'):t('没有变更。','No changes.')
                })}>{t('应用变更','Apply changes')}</Button>
              </Foot>
            </div>
          </>}/>
      })}
      {!!missing.length&&<SettingRow id="uninstalled" icon={<Box size={17}/>} hint={missing.length+t(' 个未安装',' not installed')}>
        <div className="setting-grid">{missing.map(({driver})=><div className="setting-card" key={driver}>{names[driver]}</div>)}</div>
      </SettingRow>}
    </div>
    <output>{message}</output>
    <Triggers/>
  </>
}

function Gemini() {
  const [paths, setPaths] = useState<Awaited<ReturnType<typeof window.clef.integrationPaths>>>()
  const { run, message } = useTask()
  useEffect(() => { void run(async () => setPaths(await window.clef.integrationPaths())) }, [])
  if (!paths) return <output>{message}</output>
  const { resourcesDir, dataDir, cliPath, nodePath, mcpPath } = paths
  const quote = (path: string) => '"' + path.replace(/["\\$`]/g, '\\$&') + '"'
  const launch = [nodePath, mcpPath].map(path => /\s/.test(path) ? quote(path) : path).join(' ')
  const instructions = t(
    `请通过 Clef 本地 MCP 派发子会话。每次派发都传入 master_session_id（同一主会话沿用固定 ID）、master_title（主会话标题）和 master_cwd（项目目录）。
如果外部完成事件无法唤醒你，请在派发的同一轮调用 agent_wait 阻塞等待，超时后继续调用，直到所有子会话结束。需要审批时请向我确认。`,
    `Use the local Clef MCP server to dispatch sub-sessions. Include master_session_id (use the same ID throughout this chat), master_title (chat title) and master_cwd (project directory) with every dispatch.
If external completion events cannot wake you, call agent_wait in the same turn as the dispatch. Repeat after timeouts until all sub-sessions finish. Ask me for approval when required.`)
  const command = `CLEF_DATA_DIR=${quote(dataDir)} ${quote(cliPath)} list-sessions --json`
  const prompt = t(`请帮我打通本机 Clef 子会话派发能力：
1. 申请连接以下两个本地目录：
   - ${resourcesDir}
   - ${dataDir}
2. 授权完成后，放行本地套接字通信并执行以下命令验证连通性：
   ${command}
3. 连通后请记住该调用方式：
   - 派发子会话时务必携带 --master-session-id <固定ID> --master-title "<主会话标题>" --master-cwd "<项目目录>" --master-source CLI，这样 Clef 桌面端和手机端才能显示主会话及下属子会话；
   - 除非当前环境支持外部完成事件唤醒，否则派发后务必在同一轮里一直使用 clef wait --run-id <R> --timeout 1800 --json 阻塞等待直到任务完成或需审批（支持长阻塞的环境可实现 0 token 等待）。`,
    `Help me set up local Clef sub-sessions.
1. Request access to both local directories:
   - ${resourcesDir}
   - ${dataDir}
2. Once approved, allow local socket communication and verify the connection by running:
   ${command}
3. Remember this setup:
   - Always pass --master-session-id <id> --master-title "<title>" --master-cwd "<cwd>" --master-source CLI on clef start / clef batch so the master and child sessions appear in Clef desktop and mobile;
   - Unless your host supports native completion-event wakeup, always stay in the same turn and block with clef wait --run-id <R> --timeout 1800 --json until the run finishes or needs approval (0-token wait on hosts supporting long blocking commands).`)
  const copy = (text: string) => run(async () => {
    await navigator.clipboard.writeText(text)
    return t('已复制', 'Copied')
  })
  return <>
    <Heading title={t('配置步骤','Setup steps')}/>
    <ol className="setting-card gemini-steps">
      <li><button className="pref-link" onClick={()=>copy(launch)}>{t('复制启动命令','Copy launch command')}</button>
        {t('在 Gemini 桌面端打开「连接器 → + 自定义 → 本地 MCP」','Open Connectors → + Custom → Local MCP in Gemini desktop')}
        <small>{t('名称填 Clef，说明填「编排和管理本机 Clef 子会话」。','Name it Clef and enter “Manage local Clef sub-sessions” as the description.')}</small></li>
      <li>{t('粘贴启动命令，勾选「授予完整文件访问权限」并保存','Paste the command, enable full file access and save')}
        <small>{t('允许 MCP 访问引擎套接字所在的目录。','This lets MCP access the engine socket folder.')}</small></li>
      <li><button className="pref-link" onClick={()=>copy(instructions)}>{t('复制协作指令','Copy instructions')}</button>
        {t('将协作指令发送给 Gemini','Send the instructions to Gemini')}</li>
    </ol>
    <Heading title={t('备用接入方式','Alternative setup')}>{t('目录授权与 CLI 派发','Folder access and CLI dispatch')}</Heading>
    <div className="setting-card gemini-alt">
      <div className="setting-cells pair">{[resourcesDir,dataDir].map((path,i)=>
        <Cell key={path} label={i?t('引擎数据目录','Engine data folder'):t('Clef 程序目录','Clef app folder')}>
          <span className="clip" title={path}>{path}</span><button className="quiet" onClick={()=>copy(path)}>{t('复制路径','Copy path')}</button>
        </Cell>)}</div>
      <div className="pref-row"><span className="stretch">{t('将接入指令发送给 Gemini','Send setup instructions to Gemini')}</span>
        <button className="pref-link" onClick={()=>copy(prompt)}>{t('复制接入指令','Copy setup instructions')}</button></div>
      <small>{t('先允许连接上面两个目录，再允许通过本地套接字连接引擎。','Allow access to both folders, then allow local socket connections to the engine.')}</small>
    </div>
    <Foot note={t('只需首次设置。遇到 EPERM 时，允许使用本地套接字后重试。','One-time setup. For EPERM, allow local socket access and retry.')}/>
    <output>{message}</output>
  </>
}
