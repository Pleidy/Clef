import { Fragment, Suspense, type ReactNode } from 'react'
import { Markdown } from '@clef/desktop-ui'
import { markedText } from './approval-marks'
import type { Decision } from '@clef/contracts'
import {
  ArrowDownToLine, ArrowUpFromLine, Copy, DiffCard, FileCode, FlaskConical, Folder, Globe, Pencil, Tag, Terminal,
} from '@clef/desktop-ui'
import { t } from './language'
import './request.css'

function parse(text: string) {
  try { return JSON.parse(text) } catch { return undefined }
}

export function requestText({ prompt }: Decision) {
  if (prompt.kind === 'form' && prompt.text.startsWith('[')) return prompt.fields.map(f => f.label).join(' · ')
  if (prompt.kind !== 'approval') return prompt.text
  const detail = parse(prompt.text)
  return String(detail?.input?.command ?? detail?.input?.reason ?? detail?.tool ?? prompt.text)
}

function Fields({ values }: { values: Record<string, unknown> }) {
  const labels: Record<string, string> = {
    command: t('命令', 'Command'), cwd: t('工作目录', 'Working directory'), reason: t('原因', 'Reason'), grantRoot: t('授权目录', 'Granted folder'), file_path: t('文件', 'File'),
    path: t('路径', 'Path'), old_string: t('原文', 'Original'), new_string: t('替换为', 'Replacement'), content: t('内容', 'Content'), description: t('说明', 'Description'),
    headers: t('请求头', 'Request headers'), body: t('请求体', 'Request body'), network: t('网络', 'Network'), fileSystem: t('文件系统', 'File system'), read: t('读取', 'Read'), write: t('写入', 'Write'), server: t('服务', 'Server'), tool: t('工具', 'Tool')
  }
  return <dl>{Object.entries(values).filter(([, value]) => value != null && value !== '').map(([name, value]) =>
    <div key={name}><dt>{labels[name] ?? name}</dt><dd>
      {typeof value === 'object' ? <Fields values={value as Record<string, unknown>}/> :
        ['command', 'content', 'new_string', 'old_string'].includes(name) ? <pre>{String(value)}</pre> : String(value)}
    </dd></div>)}</dl>
}

export function CopyCommand({ command, terminal }: { command: string; terminal?: boolean }) {
  return <div className="request-code">{terminal && <Terminal size={15}/>}<code>{command}</code>
    <button type="button" aria-label={t('复制命令', 'Copy command')} onClick={() => navigator.clipboard.writeText(command)}><Copy size={14}/></button>
  </div>
}

function Marks({ fields }: { fields: Record<string,unknown> }): ReactNode {
  return Object.entries(fields).map(([name, value]) => {
    const nested = value && typeof value === 'object' ? <Marks fields={value as Record<string,unknown>}/> : null
    const text = /command|path|file|cwd|directory|grantRoot|^read$|^write$|^\d+$/i.test(name) && typeof value === 'string' ? value : name
    const parts = markedText(text)
    return <Fragment key={name}>{nested}{parts.length > 0 && <div className="approval-marks">
      <b>{t('注意这些字符','Check these characters')}</b>
      <pre>{parts.map((p,i) => p.label ? <mark key={i}>{p.label}</mark> : p.text)}</pre>
    </div>}</Fragment>
  })
}

function approval(tool: string, values: Record<string, unknown>) {
  if (['commandExecution', 'Bash', 'bash', 'Shell', 'run_command'].includes(tool)) {
    const { command, CommandLine, cwd, Cwd, reason, description, Description, ...other } = values
    const directory = cwd || Cwd
    const scope = reason || description || Description
    return { title: t('允许执行这条命令吗？', 'Allow this command?'), body: <>
      {!!(command || CommandLine) && <CopyCommand command={String(command || CommandLine)} terminal/>}
      <dl>
        {!!directory && <div><dt><Folder size={14}/>{t('工作目录', 'Working directory')}</dt><dd><code>{String(directory)}</code></dd></div>}
        {!!scope && <div><dt><FlaskConical size={14}/>{t('执行范围', 'Scope')}</dt><dd>{String(scope)}</dd></div>}
      </dl>
      <Fields values={other}/>
    </> }
  }
  if (['fileChange', 'Edit', 'Write', 'MultiEdit', 'edit', 'write', 'replace_file_content', 'write_to_file'].includes(tool)) {
    const { file_path, path, TargetFile, grantRoot, patch, TargetContent, ReplacementContent, old_string = TargetContent, new_string = ReplacementContent, ...other } = values
    const name = String(file_path || path || TargetFile || '')
    return { title: t('允许修改这个文件吗？', 'Allow this file change?'), body: <>
      {typeof patch === 'string' && patch.includes('@@') ? <DiffCard open title={name || tool} patch={patch}
        meta={<><span className="completed">+{patch.match(/^\+(?!\+\+ )/gm)?.length ?? 0}</span>
          <span className="failed">−{patch.match(/^-(?!-- )/gm)?.length ?? 0}</span></>}/> :
        <>{name && <div className="request-code"><FileCode size={15}/><code>{name}</code></div>}
          {typeof old_string === 'string' && typeof new_string === 'string' ?
            <div className="request-edit"><pre>−  {old_string}</pre><pre>+  {new_string}</pre></div> :
            <Fields values={{ old_string, new_string }}/>}
          <Fields values={{ patch }}/></>}
      {!!(grantRoot || name) && <dl><div><dt><Pencil size={14}/>{t('写入范围', 'Write access')}</dt>
        <dd>{grantRoot ? String(grantRoot) : t('仅此文件', 'This file only')}</dd></div></dl>}
      <Fields values={other}/>
    </> }
  }
  if ((tool === 'permissions' && values.network) || ['WebFetch', 'webfetch', 'read_url_content', 'network'].includes(tool)) {
    const { url, Url, method, network, ...other } = values
    const address = URL.parse(String(url ?? Url))
    const protocol = address?.protocol.slice(0, -1).toUpperCase()
    const port = address?.port || (protocol === 'HTTPS' ? '443' : protocol === 'HTTP' ? '80' : '')
    return { title: address ? t('允许访问这个网络地址吗？', 'Allow this network request?') : t('申请网络权限', 'Request network access'),
      body: address ? <>
        <div className="request-code"><Globe size={15}/><code>{address.hostname}</code><Tag>{[protocol, port].filter(Boolean).join(' · ')}</Tag></div>
        <dl><div><dt><ArrowDownToLine size={14}/>{t('读取内容', 'Request')}</dt><dd><code>{[method, address.pathname + address.search].filter(Boolean).join(' ')}</code></dd></div>
          {Object.keys(other).length > 0 && <div><dt><ArrowUpFromLine size={14}/>{t('发出内容', 'Sent data')}</dt><dd><Fields values={other}/></dd></div>}
        </dl>
        <Fields values={{ network }}/>
      </> : <Fields values={values}/> }
  }
  const permissions = tool === 'permissions'
  return { title: permissions ? t('申请权限', 'Request permissions') : t('MCP 工具调用', 'MCP tool call'),
    body: <>{!permissions && <strong>{tool}</strong>}<Fields values={values}/></> }
}

export function requestDetails({ prompt, impact }: Pick<Decision, 'prompt' | 'impact'>) {
  const detail = parse(prompt.text)
  if (prompt.kind === 'approval' && detail?.tool === 'ExitPlanMode') {
    return { plan: true, title: t('审阅方案','Review plan'), body: <div className="du plan-body">
      <Suspense fallback={detail.input.plan}><Markdown text={detail.input.plan || t('未提供方案正文','No plan text provided')}/></Suspense>
    </div>, raw: null }
  }
  const parsedImpact = parse(impact)
  const raw = parsedImpact ?? detail
  const { title, body } = prompt.kind === 'approval' && detail?.tool ?
    approval(detail.tool, detail.input.rawInput ?? detail.input) :
    prompt.kind === 'approval' ? { title: t('执行端请求批准', 'Approval requested'), body: <p>{prompt.text}</p> } :
    { title: Array.isArray(detail) ? t('填写回答', 'Complete the form') : prompt.text, body: null }
  return { plan: false, title, body: <>{prompt.kind === 'approval' && detail?.input && <Marks fields={detail.input}/>}{body}{impact && impact !== prompt.text && !parsedImpact && <p>{t('影响', 'Impact')} · {impact}</p>}</>,
    raw: raw && <pre>{JSON.stringify(raw, null, 2)}</pre> }
}

export function Request(props: Pick<Decision, 'prompt' | 'impact'>) {
  const { prompt } = props
  if (prompt.kind === 'worktree') return <p>{prompt.preview.branch} → {prompt.preview.targetBranch}</p>
  const { title, body, raw } = requestDetails(props)
  return <>
    <h3>{title}</h3>{body}
    {raw && <details><summary>{t('原始 JSON', 'Raw JSON')}</summary>{raw}</details>}
  </>
}
