import { useEffect, useState } from 'react'
import { Button, Copy, FolderOpen, Globe, Input, KeyRound, Link2, RefreshCw, StatusDot } from '@clef/desktop-ui'
import { ExtensionHeader } from '../../renderer/extension-page'
import { t } from '../../renderer/language'
import { Cell } from '../../renderer/setting-row'
import type { RendererExtension } from '../renderer'
import { manifest } from './manifest'
import './connector.css'

type Config = {
  funnelEnabled: boolean; funnelPort: number; localPort: number
  accessMode: 'projects' | 'full'; customOrigin: string | null
}
type Status = {
  config: Config; running: boolean; url: string | null; error: string; expires: number | null
  tailscale: { state: string; capable: boolean }
  clients: { clientId: string; name: string; authorizedAt: number; lastActive: number }[]
  projects: string[]
}
type Pair = { code: string; expires: number }
const ask = <T,>(method: string, fields = {}) => window.clef.extension<T>('connector', { method, ...fields })

function Page({ visible }: { visible: boolean }) {
  const [status, set] = useState<Status>()
  const [pair, show] = useState<Pair>()
  const [now, tick] = useState(Date.now)
  const [origin, edit] = useState('')
  const [error, report] = useState('')
  const [copied, mark] = useState('')
  const offline = t('无法连接 Clef 引擎，请刷新重试。', 'Cannot reach the Clef engine. Refresh to retry.')
  async function run(method: string, fields = {}) {
    try {
      const next = await ask<Status>(method, fields)
      if (next.error === 'config') return report(t('请填写 HTTPS 源地址，不含路径、查询或片段。', 'Enter an HTTPS origin without a path, query or fragment.'))
      report('')
      set(next)
      if (method === 'refresh' || !status) edit(next.config.customOrigin ?? '')
      show(value => value?.expires === next.expires ? value : undefined)
    } catch { report(offline) }
  }
  const configure = (patch: Partial<Config>) => run('configure', { patch })
  useEffect(() => { if (visible) void run('status') }, [visible])
  useEffect(() => {
    if (!pair || !visible) return
    const timer = setInterval(() => {
      tick(Date.now())
      void run('status')
    }, 1000)
    return () => clearInterval(timer)
  }, [pair, visible])
  async function generate() {
    try {
      show(await ask<Pair>('createCode'))
      tick(Date.now())
    } catch { report(offline) }
  }
  async function copy(text: string) {
    await navigator.clipboard.writeText(text)
    mark(text)
    setTimeout(() => mark(''), 1800)
  }
  const header = <ExtensionHeader><Button onClick={() => run('refresh')}><RefreshCw size={14}/>{t('刷新状态', 'Refresh')}</Button></ExtensionHeader>
  if (!status) return <>{header}<p>{error || t('正在读取连接状态…', 'Loading connector…')}</p></>
  const { config, url, running, clients, projects, tailscale } = status
  const seconds = pair ? Math.max(0, Math.ceil((pair.expires - now) / 1000)) : 0
  const limited = t('仅已添加项目目录', 'Added projects only')
  const full = t('完全访问', 'Full access')
  const tone = running ? 'completed' : status.error ? 'waiting' : 'stopped'
  const template = t(
    '请以 ChatGPT 6 Pro 身份督办。先用 clef_projects 确认项目与权限，明确 cwd。按我批准的分工，用 agent_start 或 agent_batch 异步派发，每项使用 isolation: "worktree" 隔离。循环调用 agent_wait(timeout_sec: 45)，按会话或批次跟进。用 agent_view(detail: "changes") 和 agent_view(detail: "item") 核对 diff 与结果。每项提交证据卡，列出会话、工作树、改动文件、验证命令与真实结果、未验证项和风险。先展示合并预览，等我明确确认后再合并。',
    'Supervise as ChatGPT 6 Pro. Call clef_projects, confirm access and specify cwd. Dispatch approved tasks asynchronously with agent_start or agent_batch and isolation: "worktree". Loop agent_wait(timeout_sec: 45) by session or batch. Review diffs and results via agent_view(detail: "changes") and agent_view(detail: "item"). Provide an evidence card for each task with session, worktree, files, verification commands and actual results, gaps and risks. Show a merge preview and wait for my explicit confirmation before merging.')
  const copiedLabel = t('已复制', 'Copied')
  return <>{header}
    <div className="connector">
      <section className="md-card">
        <div className="pref-row"><Globe size={16}/><strong className="stretch">{t('连接概览', 'Connection overview')}</strong>
          <span className={'pref-status pill ' + tone}><StatusDot state={tone}/>{running ? t('运行中', 'Running') : status.error ? t('启动失败', 'Failed') : t('待配置', 'Setup required')}</span>
        </div>
        <div className="setting-cells">
          <Cell label={t('公网 MCP 入口', 'Public MCP endpoint')}>{url ? config.customOrigin ? t('自定义地址', 'Custom origin') : 'Funnel · ' + config.funnelPort : t('未开启', 'Off')}</Cell>
          <Cell label={t('已授权连接', 'Authorized clients')}>{clients.length}</Cell>
          <Cell label={t('访问权限范围', 'Workspace access')}>{config.accessMode === 'projects' ? limited : full}</Cell>
        </div>
        {(error || status.error) && <p role="alert">{error || (status.error === 'http' ?
          t('本机 HTTP 服务启动失败，请检查端口。', 'Local HTTP startup failed. Check the port.') :
          t('无法开启 Funnel，请检查 Tailscale 登录状态和 Funnel 权限。', 'Check Tailscale sign-in and Funnel permissions.'))}</p>}
      </section>
      <section className="md-card">
        <h2>{t('公网通道与 OAuth 配对', 'Public endpoint & OAuth pairing')}</h2>
        <label className="pref-row"><strong>Tailscale Funnel</strong>
          <small className="stretch">{tailscale.state}{tailscale.capable && t(' · 支持 Funnel', ' · Funnel available')}</small>
          <input type="checkbox" className="switch" role="switch" checked={config.funnelEnabled} onChange={e => configure({ funnelEnabled: e.target.checked })}/>
        </label>
        <div className="trigger-segment" role="group" aria-label={t('公网端口', 'Funnel port')}>
          {[443, 8443, 10000].map(port => <button key={port} aria-pressed={config.funnelPort === port}
            onClick={() => configure({ funnelPort: port })}>{port === 443 ? t('443（推荐）', '443 (recommended)') : port}</button>)}
        </div>
        <small>{t('自定义外部 HTTPS Origin（可选）· 转发至 ', 'Custom HTTPS origin (optional) · Forward to ')}http://127.0.0.1:{config.localPort}</small>
        <form className="pref-row" onSubmit={e => { e.preventDefault(); void configure({ customOrigin: origin.trim() || null }) }}>
          <Input aria-label="HTTPS Origin" placeholder="https://mcp.example.com" value={origin} onChange={e => edit(e.target.value)}/>
          <Button type="submit">{t('保存', 'Save')}</Button>
        </form>
        <div className="pref-row connector-url"><Link2 size={15}/><code className="stretch">{url ?? t('开启 Funnel 或填写外部地址', 'Enable Funnel or set an origin')}</code>
          <Button disabled={!url} onClick={() => copy(url!)}><Copy size={14}/>{url && copied === url ? copiedLabel : t('复制地址', 'Copy URL')}</Button>
        </div>
        <div className="pref-row connector-divider"><KeyRound size={16}/><div className="stretch">
          {pair && seconds > 0 ? <><b className="connector-code">{pair.code}</b><small>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</small></> :
            <strong>{t('一次性配对码 · 2 分钟有效', 'One-time code · valid for 2 minutes')}</strong>}
        </div><Button tone="primary" onClick={generate}>{t('生成配对码', 'Generate code')}</Button></div>
        <div className="pref-row connector-divider"><strong className="stretch">{t('已授权连接', 'Authorized clients')} · {clients.length}</strong>
          <button className="connector-revoke" disabled={!clients.length} onClick={() => run('revokeAll')}>{t('吊销全部', 'Revoke all')}</button>
        </div>
        {clients.map(c => <div className="pref-row" key={c.clientId}><div className="stretch">{c.name}
          <p>{t('授权于 ', 'Authorized ')}{new Date(c.authorizedAt).toLocaleString()} · {t('最后活跃 ', 'Last active ')}{new Date(c.lastActive).toLocaleString()}</p></div>
          <button className="connector-revoke" onClick={() => run('revokeClient', { clientId: c.clientId })}>{t('吊销', 'Revoke')}</button></div>)}
      </section>
      <section className="md-card">
        <h2>{t('工作区访问权限', 'Workspace access')}</h2>
        <div className="trigger-segment" role="group" aria-label={t('权限范围', 'Scope')}>
          {(['projects', 'full'] as const).map(accessMode => <button key={accessMode} aria-pressed={config.accessMode === accessMode}
            onClick={() => configure({ accessMode })}>{accessMode === 'projects' ? limited : full}</button>)}
        </div>
        <p>{config.accessMode === 'projects' ? t('远程派发与会话操作仅限 Clef 已添加的项目目录。', 'Remote tasks and session actions are limited to projects added in Clef.') :
          t('允许远程操作本机任意有效绝对目录，包括创建和合并独立工作树。', 'Remote access covers any existing absolute directory on this Mac, including worktree creation and merging.')}
          {t('执行端仍遵循「设置 → 执行端」中的权限。', ' Permissions in Settings → Providers still apply.')}</p>
        <strong>{t('已添加项目', 'Added projects')} · {projects.length}</strong>
        {projects.map(path => <div className="pref-row" key={path}><FolderOpen size={14}/><code>{path}</code></div>)}
      </section>
      <section className="md-card">
        <h2>{t('接入 ChatGPT 6 Pro', 'Connect ChatGPT 6 Pro')}</h2>
        <ol>
          <li>{t('在 ChatGPT → 设置 → 应用与连接器中开启开发者模式。', 'In ChatGPT → Settings → Apps & Connectors, enable developer mode.')}</li>
          <li>{t('添加自定义 MCP，粘贴上方公网 MCP 地址，选择 OAuth。', 'Add a custom MCP, paste the public MCP URL above and choose OAuth.')}</li>
          <li>{t('在 Clef 生成配对码，在授权页输入 6 位数字并批准。', 'Generate a code in Clef and enter the six digits on the authorization page to approve.')}</li>
        </ol>
        <div className="pref-row connector-divider"><strong className="stretch">{t('6 Pro 督办 · 隔离工作树 · 证据卡验收', '6 Pro supervision · Isolated worktrees · Evidence review')}</strong>
          <Button onClick={() => copy(template)}><Copy size={14}/>{copied === template ? copiedLabel : t('复制协作指令', 'Copy prompt')}</Button></div>
      </section>
    </div>
  </>
}

export default { manifest, Icon: Link2, Page } satisfies RendererExtension
