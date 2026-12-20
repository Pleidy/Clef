import { useEffect, useState } from 'react'
import type { AdminResult, Driver } from '@clef/contracts'
import { admin, useTask } from './actions'
import { Button, ChevronDown, ChevronRight, Copy, Layers, Tag, Undo2 } from '@clef/desktop-ui'
import { names, ProviderIcon } from './models'
import { t } from './language'
import './settings-pages.css'

type Preview = Extract<AdminResult, { kind: 'preview' }> & { driver: Driver; enabled: boolean }

export default function Integrations() {
  return <>
    <div className="pref-title"><h1>{t('集成', 'Integrations')}</h1></div>
    <p className="pref-summary">{t('连接外部主控助手，管理本机执行端的 MCP 配置与技能。',
      'Connect a lead assistant and manage MCP settings and skills for local providers.')}</p>
    <div className="pref-head"><h2>{t('外部主控助手', 'External assistant')}</h2></div>
    <Gemini/>
    <Mcp/>
  </>
}

function reveal(panel: HTMLDivElement | null) {
  panel?.parentElement?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
}

function Mcp() {
  const [targets, set] = useState<Extract<AdminResult, { kind: 'integrations' }>['targets']>([])
  const [preview, show] = useState<Preview>()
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
  return <>
    <div className="pref-head"><h2>{t('本机执行端 MCP 自动注入', 'Automatic MCP setup')}</h2>
      <small>{t('配置、技能与扩展在重新打开执行端后生效。', 'Restart the provider to activate settings, skills and extensions.')}</small>
    </div>
    <fieldset disabled={busy} className="pref-rows mcp-targets">
      {targets.map(({ driver, mcp, ...features }) => {
        const active = Object.entries({ mcp, ...features }).filter(([, on]) => on)
        const open = preview?.driver === driver
        return <section key={driver}>
          <div className="pref-row pref-item">
            <ProviderIcon id={driver}/><strong>{names[driver]}</strong>
            <div className="pref-row stretch badges">
              {active.length ? active.map(([key]) => <span className="cf-tag positive" key={key}>{entries[key]}</span>) : <Tag>{t('未启用', 'Off')}</Tag>}
            </div>
            {undo[driver] && <button className="pref-bare" onClick={() => run(async () => {
              await admin({ kind: 'undo', transactionId: undo[driver] }, 'applied')
              remember(driver)
              show(undefined)
              await refresh()
              return t('已撤销变更。', 'Changes undone.')
            })}><Undo2 size={14}/>{t('撤销变更', 'Undo changes')}</button>}
            <Button aria-expanded={open} onClick={() => open ? show(undefined) : run(async () => {
              const enabled = !mcp
              show({ ...await admin({ kind: 'preview', driver, enabled }, 'preview'), driver, enabled })
            })}>{mcp ? t('预览移除', 'Preview removal') : t('预览接入', 'Preview setup')}<ChevronDown size={14}/></Button>
          </div>
          {open && <div className="mcp-preview" ref={reveal}>
            {preview.changes.map(change => <div key={change.path} className="mcp-change">
              <span className="cf-tag" data-action={change.action}>{labels[change.action]}</span>
              <b>{entries[change.entry]}</b><code>{change.path}</code>
            </div>)}
            <div className="pref-row">
              <small className="stretch">{preview.changes.some(c => c.action === 'conflict') &&
                t('冲突项将保留原文件。', 'Conflicting files will be preserved.')}</small>
              <Button onClick={() => show(undefined)}>{t('取消', 'Cancel')}</Button>
              <Button tone="primary" onClick={() => run(async () => {
                const result = await admin({ kind: 'apply', driver, enabled: preview.enabled, revision: preview.revision }, 'applied')
                if (result.transactionId) remember(driver, result.transactionId)
                show(undefined)
                await refresh()
                return result.transactionId ? t('已应用，请重新打开执行端。', 'Applied. Restart the provider.') : t('没有变更。', 'No changes.')
              })}>{t('应用变更', 'Apply changes')}</Button>
            </div>
          </div>}
        </section>
      })}
    </fieldset>
    <output>{message}</output>
  </>
}

function Gemini() {
  const [paths, setPaths] = useState<Awaited<ReturnType<typeof window.clef.integrationPaths>>>()
  const [expanded, setExpanded] = useState(false)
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
  const pathBar = (path: string) => <div className="pref-row copy-path">
    <code className="stretch" title={path}>{path}</code>
    <button aria-label={t('复制', 'Copy')} onClick={() => copy(path)}><Copy size={15}/></button>
  </div>
  return <section className="cf-card gemini">
    <div className="pref-row gemini-top">
      <div className="stretch">
        <div className="pref-row"><strong>{t('Gemini 桌面端 · 本地 MCP', 'Gemini desktop · Local MCP')}</strong>
          <Tag tone="accent">{t('推荐', 'Recommended')}</Tag></div>
        <p>{t('在 Gemini 中添加 Clef 连接器，即可派发和管理本机子会话。',
          'Add the Clef connector to dispatch and manage local sub-sessions in Gemini.')}</p>
        <div className="pref-row">
          <Button tone="primary" onClick={() => copy(launch)}><Copy size={14}/>{t('复制启动命令', 'Copy launch command')}</Button>
          <Button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? t('收起配置步骤', 'Hide setup steps') : t('展开配置步骤', 'Show setup steps')}<ChevronDown size={14}/>
          </Button>
        </div>
      </div>
      <div className="pref-row gemini-diagram" aria-hidden="true">
        <ProviderIcon id="gemini"/><i/><span className="pref-icon tinted"><Layers size={23}/></span><i/><ProviderIcon id="codex"/>
      </div>
    </div>
    {expanded && <ol>
      <li><b>{t('在 Gemini 桌面端打开「连接器 → + 自定义 → 本地 MCP」', 'In Gemini desktop, open Connectors → + Custom → Local MCP')}</b>
        <small>{t('名称', 'Name')}　<code>Clef</code>　　 {t('说明　编排和管理本机 Clef 子会话', 'Description　Orchestrate and manage local Clef sub-sessions')}</small></li>
      <li><b>{t('粘贴启动命令，勾选「授予完整文件访问权限」并保存', 'Paste the launch command, select “Grant full file access” and save')}</b>
        {pathBar(launch)}
        <small>{t('允许 MCP 进程访问引擎套接字所在目录', 'Allows MCP to access the engine socket in')} <code>{dataDir}</code></small></li>
      <li><b>{t('复制协作指令并发送给 Gemini', 'Send the collaboration instructions to Gemini')}</b>
        <pre>{instructions}</pre>
        <Button onClick={() => copy(instructions)}><Copy size={14}/>{t('复制协作指令', 'Copy instructions')}</Button></li>
    </ol>}
    <details>
      <summary className="pref-row"><ChevronRight className="disclosure" size={14}/>{t('备选方式：目录授权 + CLI 派发', 'Alternative: folder access + CLI dispatch')}</summary>
      <ol>
        <li><b>{t('确认本机路径', 'Check local paths')}</b>
          <small>{t('Clef 程序目录', 'Clef application folder')}</small>{pathBar(resourcesDir)}
          <small>{t('Clef 引擎数据目录', 'Clef engine data folder')}</small>{pathBar(dataDir)}</li>
        <li><b>{t('复制接入指令并发送给 Gemini', 'Send setup instructions to Gemini')}</b>
          <pre>{prompt}</pre>
          <Button onClick={() => copy(prompt)}><Copy size={14}/>{t('复制接入指令', 'Copy setup instructions')}</Button></li>
        <li><b>{t('在 Gemini 中确认两次授权', 'Approve both prompts in Gemini')}</b>
          <small>{t('先允许连接上述两个目录，再允许沙盒通过本地 Unix 套接字连接 clefd。子会话由本机 clefd 启动，沿用本机网络和登录状态。',
            'First allow access to both folders. Then allow the sandbox to reach clefd through its local Unix socket. The host runs sub-sessions using your existing network and sign-ins.')}
            {t('只需首次设置。在同一对话中或保存记忆后，直接说“用 Clef 派发 Codex 子会话”即可。',
              'Set this up once. In the same chat or after saving it to memory, say “Start a Codex sub-session with Clef.”')}
            {t('遇到 EPERM 时，请允许该命令使用本地套接字通信后重试。',
              'If you see EPERM, allow local socket communication for the command and retry.')}</small></li>
      </ol>
    </details>
    <output>{message}</output>
  </section>
}
