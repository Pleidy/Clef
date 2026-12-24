import { useEffect, useState } from 'react'
import { Button, ChevronDown, ChevronRight, Folder, FolderPlus, Info, RefreshCw, Tag } from '@clef/desktop-ui'
import type { AdminResult } from '@clef/contracts'
import { admin, OperationError, useTask } from './actions'
import { t } from './language'
import { ownershipText } from './external-history'

const api = window.clef
type HistoryDriver = 'codex' | 'claude' | 'gemini'

export default function NativeHistory({ open, upgrade }: { upgrade(): void; open(run: string, session: string): void }) {
  const [driver, setDriver] = useState<HistoryDriver>('codex')
  const [roots, setRoots] = useState<string[]>([])
  const [history, setHistory] = useState<Extract<AdminResult, { kind: 'history' }>>()
  const [detail, setDetail] = useState<Extract<AdminResult, { kind: 'detail' }>>()
  const [prompt, setPrompt] = useState(t(
    '请只读核对中断前的进度和当前 Git 状态，汇报已完成、未完成和建议的下一步。不要改文件、重跑任务或派发子代理。',
    'Review progress and Git status. Report completed work, remaining work and next steps. Do not edit files, rerun tasks or delegate.'))
  const { run, busy, message } = useTask()
  const refresh = (edit?: Parameters<typeof api.codexHistoryRoots>[0]) => run(async () => {
    if (driver === 'codex') setRoots(await api.codexHistoryRoots(edit))
    setDetail(undefined)
    setHistory(await admin({ kind: 'history', driver }, 'history'))
  })
  useEffect(() => { void refresh() }, [driver])
  function read(nativeId: string, offset = 0) {
    return run(async () => {
      const page = await admin({ kind: 'detail', driver, nativeId, offset }, 'detail')
      if (offset && detail) page.messages.unshift(...detail.messages)
      setDetail(page)
    })
  }
  function takeover(nativeId: string, mode?: 'queue' | 'fork') {
    return run(async () => {
      const runId = crypto.randomUUID()
      const { receipt } = await admin({ kind: 'takeover', driver, nativeId, runId, prompt, mode }, 'takeover')
      if (receipt.type === 'receipt.error') throw new OperationError(receipt.code)
      if (receipt.result.status === 'rejected') throw new OperationError(receipt.result.reason)
      if (receipt.result.status === 'accepted' && receipt.result.sessionId) open(runId, receipt.result.sessionId)
    })
  }
  const yesterday = new Date()
  yesterday.setDate(yesterday.getDate() - 1)
  return <div className="native-history">
    <div className="pref-title"><h1>{t('原生历史', 'Native history')}</h1>
      <select disabled={busy} aria-label={t('执行端', 'Provider')} value={driver} onChange={e => {
        setHistory(undefined)
        setDriver(e.target.value as HistoryDriver)
      }}><option value="codex">Codex</option><option value="claude">Claude Code</option><option value="gemini">Gemini CLI</option></select>
    </div>
    {driver === 'codex' && <>
    <div className="pref-head">
      <h2>{t('Codex 历史来源', 'Codex history sources')}</h2>
      <Button disabled={busy} onClick={() => refresh('add')}><FolderPlus size={15}/>{t('添加目录', 'Add folder')}</Button>
    </div>
    <section className="cf-card pref-rows native-sources">
      <div className="pref-row"><Folder size={16}/><code className="stretch">~/.codex</code><Tag>{t('本机默认', 'Local default')}</Tag></div>
      {roots.map(path => <div className="pref-row" key={path}>
        <Folder size={16}/><code className="stretch">{path}</code>
        <button className="pref-bare" disabled={busy} onClick={() => refresh({ remove: path })}>{t('移出列表', 'Remove')}</button>
      </div>)}
    </section>
    <div className="pref-hint"><Info size={14}/>{t('接管额外目录的会话时，Clef 在本机分叉新线程，保留原记录。',
      'Taking over a session from another folder forks a local thread and preserves the original.')}</div>
    </>}
    <div className="pref-head"><h2>{t('接管后发送', 'Message on takeover')}</h2>
      <small>{t('在原工作目录运行，使用模型额度', 'Runs in the original folder and uses model credits')}</small></div>
    <textarea className="wide-text" rows={1} value={prompt} aria-label={t('接管后发送', 'Message on takeover')} onChange={e => setPrompt(e.target.value)}/>
    {driver==='gemini' && history?.sessions.some(s => s.loadSession === false) && <Button onClick={upgrade}>
      {t('升级 Gemini CLI 以接管会话', 'Upgrade Gemini CLI to take over sessions')}</Button>}
    <div className="pref-head"><h2>{t('原生会话', 'Native sessions')}</h2>
      <Button disabled={busy} onClick={() => refresh()}><RefreshCw size={14}/>{t('刷新', 'Refresh')}</Button></div>
    <output>{busy && history?.sessions.length ? t('正在读取…','Loading…') : message}</output>
    {!history?.sessions.length ? <p>{busy ? t('正在读取…', 'Loading…') : t('暂无会话', 'No sessions')}</p> :
      <section className="cf-card pref-rows native-sessions">
        {history.sessions.map(row => {
          const expanded = detail?.session.nativeId === row.nativeId
          const { nativeId, title, cwd, updatedAt, writer, loadSession, ownership } = expanded ? detail.session : row
          const held = ownership?.holder && cwd !== 'unresolved' && loadSession !== false
          const date = new Date(updatedAt)
          const toggle = () => expanded ? setDetail(undefined) : read(nativeId)
          return <div key={nativeId}>
            <div className="pref-row">
              <button className="pref-row stretch" disabled={busy} aria-expanded={expanded} onClick={toggle} title={nativeId}>
                {expanded ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}
                <span className="stretch"><strong className="clip" title={title}>{title || (driver === 'claude' ? row.origin === 'desktop' ? t('Claude 桌面端','Claude Desktop') : 'Claude Code' : nativeId)}</strong>
                  <code className="clip" title={cwd}>{cwd === 'unresolved' ? t('目录未解析，仅查看', 'Unresolved folder, read only') : cwd}</code></span>
              </button>
              <time title={date.toLocaleString(document.documentElement.lang)}>
                {date.toDateString() === yesterday.toDateString() ? t('昨天', 'Yesterday') : (date.getMonth() + 1) + '/' + date.getDate()} {date.toTimeString().slice(0, 5)}
              </time>
              <button className="pref-bare" disabled={busy} onClick={toggle}>{expanded ? t('收起', 'Hide') : t('查看', 'View')}</button>
              {held ? <>
                <Button disabled={busy || !prompt.trim()} onClick={() => takeover(nativeId, 'queue')}>{t('排队', 'Queue')}</Button>
                {ownership.fork && <Button disabled={busy || !prompt.trim()} onClick={() => takeover(nativeId, 'fork')}>
                  {t('分叉成新会话', 'Fork session')}</Button>}
              </> : <Button tone={expanded ? 'primary' : 'default'} disabled={busy || loadSession === false || !!writer || !prompt.trim()} onClick={() => takeover(nativeId)}>
                {loadSession === false || writer ? t('仅查看', 'Read only') : t('接管', 'Take over')}</Button>}
            </div>
            {ownershipText(ownership) && <div className="pref-hint">{ownershipText(ownership)}</div>}
            {expanded && <div className="native-detail">
              {detail.messages.map(({ role, text, meta }, i) => <div key={i}>
                <span>{{ user: t('用户', 'You'), assistant: t('助手', 'Assistant'), tool: t('工具', 'Tool') }[role]}</span>
                {meta?.thinking && <pre>{meta.thinking}</pre>}
                {meta?.tools?.map((tool, index) => <pre key={index}>{tool.summary}</pre>)}
                {text && <pre>{text}</pre>}</div>)}
              {detail.next !== null && <Button disabled={busy} onClick={() => read(nativeId, detail.next!)}>{t('更多消息', 'More messages')}</Button>}
            </div>}
          </div>
        })}
        {history.next !== null && <Button disabled={busy} onClick={() => run(async () => {
          const page = await admin({ kind: 'history', driver, offset: history.next! }, 'history')
          setHistory({ ...page, sessions: [...history.sessions, ...page.sessions] })
        })}>{t('更多会话', 'More sessions')}</Button>}
      </section>}
  </div>
}
