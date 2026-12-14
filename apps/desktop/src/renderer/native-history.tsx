import { useEffect, useState } from 'react'
import { Button, ChevronDown, ChevronRight, Folder, FolderPlus, Info, RefreshCw, Tag } from '@clef/desktop-ui'
import type { AdminResult } from '@clef/contracts'
import { admin, OperationError, useTask } from './actions'
import { t } from './language'

const api = window.clef
const driver = 'codex'

export default function NativeHistory({ open }: { open(run: string, session: string): void }) {
  const [roots, setRoots] = useState<string[]>([])
  const [history, setHistory] = useState<Extract<AdminResult, { kind: 'history' }>>()
  const [detail, setDetail] = useState<Extract<AdminResult, { kind: 'detail' }>>()
  const [prompt, setPrompt] = useState(t(
    '请只读核对中断前的进度和当前 Git 状态，汇报已完成、未完成和建议的下一步。不要改文件、重跑任务或派发子代理。',
    'Review progress and Git status. Report completed work, remaining work and next steps. Do not edit files, rerun tasks or delegate.'))
  const { run, busy, message } = useTask()
  const refresh = (edit?: Parameters<typeof api.codexHistoryRoots>[0]) => run(async () => {
    setRoots(await api.codexHistoryRoots(edit))
    setDetail(undefined)
    setHistory(await admin({ kind: 'history', driver }, 'history'))
  })
  useEffect(() => { void refresh() }, [])
  function read(nativeId: string, offset = 0) {
    return run(async () => {
      const page = await admin({ kind: 'detail', driver, nativeId, offset }, 'detail')
      if (offset && detail) page.messages.unshift(...detail.messages)
      setDetail(page)
    })
  }
  function takeover(nativeId: string) {
    return run(async () => {
      const runId = crypto.randomUUID()
      const { receipt } = await admin({ kind: 'takeover', driver, nativeId, runId, prompt }, 'takeover')
      if (receipt.type === 'receipt.error') throw new OperationError(receipt.code)
      if (receipt.result.status === 'rejected') throw new OperationError(receipt.result.reason)
      if (receipt.result.status === 'accepted' && receipt.result.sessionId) open(runId, receipt.result.sessionId)
    })
  }
  const yesterday = new Date()
  yesterday.setDate(yesterday.getDate() - 1)
  return <div className="native-history">
    <div className="pref-title"><h1>{t('原生历史', 'Native history')}</h1></div>
    <p className="pref-summary">{t('查看本机 Codex 的会话记录，或接管会话继续工作。', 'Browse local Codex sessions or take one over to continue working.')}</p>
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
    <div className="pref-head"><h2>{t('接管后发送', 'Message on takeover')}</h2>
      <small>{t('在原工作目录运行，使用模型额度', 'Runs in the original folder and uses model credits')}</small></div>
    <textarea className="wide-text" rows={1} value={prompt} aria-label={t('接管后发送', 'Message on takeover')} onChange={e => setPrompt(e.target.value)}/>
    <div className="pref-head"><h2>{t('原生会话', 'Native sessions')}</h2>
      <Button disabled={busy} onClick={() => refresh()}><RefreshCw size={14}/>{t('刷新', 'Refresh')}</Button></div>
    <output>{message}</output>
    {!history?.sessions.length ? <p>{busy ? t('正在读取…', 'Loading…') : t('暂无会话', 'No sessions')}</p> :
      <section className="cf-card pref-rows native-sessions">
        {history.sessions.map(({ nativeId, title, cwd, updatedAt, writer }) => {
          const expanded = detail?.session.nativeId === nativeId
          const date = new Date(updatedAt)
          const toggle = () => expanded ? setDetail(undefined) : read(nativeId)
          return <div key={nativeId}>
            <div className="pref-row">
              <button className="pref-row stretch" disabled={busy} aria-expanded={expanded} onClick={toggle} title={nativeId}>
                {expanded ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}
                <span className="stretch"><strong className="clip" title={title}>{title || nativeId}</strong>
                  <code className="clip" title={cwd}>{cwd}</code></span>
              </button>
              <time title={date.toLocaleString(document.documentElement.lang)}>
                {date.toDateString() === yesterday.toDateString() ? t('昨天', 'Yesterday') : (date.getMonth() + 1) + '/' + date.getDate()} {date.toTimeString().slice(0, 5)}
              </time>
              <button className="pref-bare" disabled={busy} onClick={toggle}>{expanded ? t('收起', 'Hide') : t('查看', 'View')}</button>
              <Button tone={expanded ? 'primary' : 'default'} disabled={busy || !!writer || !prompt.trim()} onClick={() => takeover(nativeId)}>
                {writer ? t('占用中', 'In use') : t('接管', 'Take over')}</Button>
            </div>
            {expanded && <div className="native-detail">
              {detail.messages.map(({ role, text }, i) => <div key={i}>
                <span>{{ user: t('用户', 'You'), assistant: t('助手', 'Assistant'), tool: t('工具', 'Tool') }[role]}</span>
                <pre>{text}</pre></div>)}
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
