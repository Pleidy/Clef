import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button, Choice, MessageSquare, Folder, RefreshCw } from '@clef/desktop-ui'
import type { AdminResult } from '@clef/contracts'
import { admin, OperationError, useTask } from './actions'
import { t } from './language'
import { Cell, Foot, Heading } from './setting-row'
import { ownershipText } from './external-history'

const api = window.clef
type HistoryDriver = 'agy' | 'codex' | 'claude' | 'gemini'

export default function NativeHistory({ open, upgrade }: { upgrade(): void; open(run: string, session: string): void }) {
  const [driver, setDriver] = useState<HistoryDriver>('codex')
  const [roots, setRoots] = useState<string[]>([])
  const [history, setHistory] = useState<Extract<AdminResult, { kind: 'history' }>>()
  const [detail, setDetail] = useState<Extract<AdminResult, { kind: 'detail' }>>()
  const preview=useRef<HTMLDivElement>(null)
  const prepend=useRef<{node:HTMLDivElement,height:number}|undefined>(undefined)
  useLayoutEffect(()=>{
    const node=preview.current
    const anchor=prepend.current
    prepend.current=undefined
    if(node)node.scrollTop=anchor?.node===node ? node.scrollTop+node.scrollHeight-anchor.height : node.scrollHeight
  },[detail])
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
  useEffect(()=>{
    if(driver!=='codex')return
    const ids=history?.sessions.filter(row=>row.writer==='unknown' && !row.ownership).map(row=>row.nativeId) ?? []
    if(detail?.session.writer==='unknown' && !detail.session.ownership)ids.push(detail.session.nativeId)
    if(!ids.length)return
    const timer=setTimeout(async()=>{
      const rows=await Promise.all([...new Set(ids)].map(nativeId=>admin({kind:'detail',driver,nativeId,limit:0},'detail')))
      const updated=(row:typeof rows[number]['session'])=>rows.find(r=>r.session.nativeId===row.nativeId)?.session ?? row
      setHistory(last=>last && {...last,sessions:last.sessions.map(updated)})
      setDetail(last=>last && {...last,session:updated(last.session)})
    },500)
    return ()=>clearTimeout(timer)
  },[driver,history,detail])
  function read(nativeId: string, offset = 0) {
    return run(async () => {
      const page = await admin({ kind: 'detail', driver, nativeId, offset, fromEnd:true }, 'detail')
      if (offset && detail) {
        if(page.revision!==detail.revision || page.session.updatedAt!==detail.session.updatedAt) {
          setDetail(await admin({kind:'detail',driver,nativeId,fromEnd:true},'detail'))
          return
        }
        const node=preview.current
        if(node)prepend.current={node,height:node.scrollHeight}
        page.messages.push(...detail.messages)
      }
      setDetail(page)
    })
  }
  function takeover(driver:Exclude<HistoryDriver,'agy'>,nativeId: string, mode?: 'queue' | 'fork') {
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
    <Heading title={t('历史来源','History sources')} add={driver==='codex'?t('添加目录','Add folder'):undefined} onAdd={()=>refresh('add')}/>
    <div className="setting-card native-sources">
      <div className="setting-cells">
        <Cell label={t('执行端','Provider')}>
          <Choice disabled={busy} label={t('执行端','Provider')} value={driver} choices={[
            {id:'codex',label:'Codex'},{id:'claude',label:'Claude Code'},{id:'gemini',label:'Gemini CLI'},{id:'agy',label:'Antigravity'},
          ]} change={v=>{setHistory(undefined);setDriver(v as HistoryDriver)}}/>
        </Cell>
        {driver==='codex'&&<div>
          <div className="pref-row"><Folder size={15}/><span className="stretch">~/.codex</span><small>{t('本机默认','Local default')}</small></div>
          {roots.map(path=><div className="pref-row" key={path}>
            <Folder size={15}/><span className="clip stretch" title={path}>{path}</span>
            <button className="quiet" disabled={busy} onClick={()=>refresh({remove:path})}>{t('移出列表','Remove')}</button>
          </div>)}
        </div>}
      </div>
      {driver==='codex'&&<small>{t('接管额外目录的会话时，Clef 在本机分叉新线程，保留原记录。',
        'Taking over a session from another folder forks a local thread and preserves the original.')}</small>}
    </div>
    {driver!=='agy' && <><Heading title={t('接管后发送','Message on takeover')}>
      <small>{t('在原工作目录运行，使用模型额度','Runs in the original folder and uses model credits')}</small>
    </Heading>
    <div className="setting-card"><textarea rows={2} value={prompt} aria-label={t('接管后发送','Message on takeover')} onChange={e=>setPrompt(e.target.value)}/></div></>}
    {driver==='gemini' && history?.sessions.some(s => s.loadSession === false) && <Button onClick={upgrade}>
      {t('升级 Gemini CLI 以接管会话', 'Upgrade Gemini CLI to take over sessions')}</Button>}
    <Heading title={t('原生会话','Native sessions')}>
      <button disabled={busy} aria-label={t('刷新','Refresh')} onClick={()=>refresh()}><RefreshCw size={14}/></button>
    </Heading>
    <output>{busy && history?.sessions.length ? t('正在读取…','Loading…') : message}</output>
    {!history?.sessions.length ? <p>{busy ? t('正在读取…', 'Loading…') : t('暂无会话', 'No sessions')}</p> :
      <section className="setting-card native-sessions">
        {history.sessions.map(row => {
          const expanded = detail?.session.nativeId === row.nativeId
          const { nativeId, title, cwd, updatedAt, writer, loadSession, ownership } = expanded ? detail.session : row
          const held = ownership?.holder && cwd !== 'unresolved' && loadSession !== false
          const date = new Date(updatedAt)
          const toggle = () => expanded ? setDetail(undefined) : read(nativeId)
          return <div key={nativeId}>
            <div className="pref-row">
              <button className="pref-row stretch" disabled={busy} aria-expanded={expanded} onClick={toggle} title={nativeId}>
                <MessageSquare size={14}/>
                <strong className="clip" title={title}>{title || (driver === 'claude' ? row.origin === 'desktop' ? t('Claude 桌面端','Claude Desktop') : 'Claude Code' : nativeId)}</strong>
                  <code className="clip" title={cwd}>{cwd === 'unresolved' ? t('目录未解析，仅查看', 'Unresolved folder, read only') : cwd}</code>
              </button>
              {updatedAt > 0 && <time title={date.toLocaleString(document.documentElement.lang)}>
                {date.toDateString() === yesterday.toDateString() ? t('昨天', 'Yesterday') : (date.getMonth() + 1) + '/' + date.getDate()} {date.toTimeString().slice(0, 5)}
              </time>}
              {driver==='agy' ? null : held ? <>
                <Button disabled={busy || !prompt.trim()} onClick={() => takeover(driver,nativeId, 'queue')}>{t('排队', 'Queue')}</Button>
                {ownership.fork && <Button disabled={busy || !prompt.trim()} onClick={() => takeover(driver,nativeId, 'fork')}>
                  {t('分叉成新会话', 'Fork session')}</Button>}
              </> : <Button tone="plain" disabled={busy || cwd==='unresolved' || loadSession === false || !!writer || !prompt.trim()} onClick={() => takeover(driver,nativeId)}>
                {driver==='codex' && writer==='unknown' && !ownership ? t('检查中…','Checking…') : cwd==='unresolved'||loadSession === false || writer ? t('仅查看', 'Read only') : t('接管', 'Take over')}</Button>}
            </div>
            {ownershipText(ownership) && <div className="pref-hint">{ownershipText(ownership)}</div>}
            {expanded && <div className="native-detail" ref={preview} style={{overflowAnchor:'none'}}
              onWheel={event=>{
                if(!busy && detail.next!=null && event.deltaY<0 && event.currentTarget.scrollTop<80)void read(nativeId,detail.next)
              }}>
              {detail.next !== null && <Button disabled={busy} onClick={() => read(nativeId, detail.next!)}>{t('更早消息', 'Earlier messages')}</Button>}
              {detail.messages.map(({ role, text, meta }, i) => <div key={i}>
                <span>{{ user: t('用户', 'You'), assistant: t('助手', 'Assistant'), tool: t('工具', 'Tool') }[role]}</span>
                {meta?.thinking && <pre>{meta.thinking}</pre>}
                {meta?.tools?.map((tool, index) => <pre key={index}>{tool.summary}</pre>)}
                {text && <pre>{text}</pre>}</div>)}
            </div>}
          </div>
        })}
      </section>}
    <Foot note={t('点击会话可查看消息','Select a session to read messages')}>
        {history && history.next !== null && <button className="quiet" disabled={busy} onClick={() => run(async () => {
          const page = await admin({ kind: 'history', driver, offset: history.next! }, 'history')
          setHistory({ ...page, sessions: [...history.sessions, ...page.sessions] })
        })}>{t('更多会话', 'More sessions')}</button>}
    </Foot>
  </div>
}
