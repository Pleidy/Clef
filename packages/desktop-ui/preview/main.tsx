import { Suspense, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Composer, DiffViewer, MessageBlocks, SessionManager, Usage, type QueuedMessage, type SessionRecord } from '../src/index.ts'
import { capabilities, chart, files, patch, sample } from './fixtures.ts'
import './style.css'

const query = new URLSearchParams(location.search)
const locale = query.get('locale') === 'en' ? 'en' : 'zh-CN'
const t = (zh: string, en: string) => locale === 'en' ? en : zh
const theme = query.get('theme') === 'dark' ? 'dark' : 'light'
const appearance = { locale, theme } as const
const views = {
  messages: t('轮次详情', 'Turn details'), gallery: t('图片', 'Images'), diff: t('文件变更', 'File changes'),
  usage: t('用量', 'Usage'), composer: t('消息输入', 'Message'), sessions: t('会话管理', 'Sessions'),
}
const view = (query.get('view') ?? 'messages') as keyof typeof views
const large = query.has('large')
const { blocks, tools, decisions, sessions } = sample(locale)
document.documentElement.lang = locale
document.documentElement.dataset.theme = theme
document.title = views[view]

function navigate(key: string, value: string) {
  query.set(key, value)
  location.search = query.toString()
}

function Messages() {
  const [streaming, stream] = useState(query.has('stream'))
  const [review, show] = useState(false)
  const data = large ? [{ ...blocks[0], kind: 'text' as const, text: 'line\n'.repeat(100000) }]
    : query.has('code') ? [{ ...blocks[4], text: '```ts\n' + Array.from({ length: 18 }, (_, i) =>
      `const result${i} = read("key-${i}")`).join('\n') + '\n```' }] : blocks
  const frames = streaming ? data.map((b, i) => i === 5 ? { ...b, text: b.text.split('  return entry')[0], mode: 'replace' as const } : b) : data
  return <>
    <MessageBlocks {...appearance} blocks={frames} tools={tools} decisions={decisions} onDecision={() => show(!review)} />
    {review && <p>{t('等待主会话处理', 'Awaiting review')}</p>}
    <button className="preview-action" onClick={() => stream(!streaming)}>
      {streaming ? t('接收终稿', 'Receive final') : t('查看流式增量', 'View stream')}
    </button>
  </>
}

function Editor() {
  const [busy, setBusy] = useState(query.has('busy'))
  const [id, setId] = useState('alpha')
  const [fail, setFail] = useState(query.has('fail'))
  const [submitted, setSubmitted] = useState('')
  const [queue, update] = useState<QueuedMessage[]>(busy ? [
    { operationId: 'q1', prompt: t('补充并发读取的测试用例', 'Add a concurrent read test') },
    { operationId: 'q2', prompt: t('运行基准测试并比较缓存命中率', 'Benchmark cache hits') },
  ] : [])
  return <>
    <div className="preview-switches">
      <button onClick={() => setId(id === 'alpha' ? 'beta' : 'alpha')}>{id}</button>
      <label><input type="checkbox" checked={busy} onChange={() => setBusy(!busy)} />{t('执行中', 'Busy')}</label>
      <label><input type="checkbox" checked={fail} onChange={() => setFail(!fail)} />{t('发送失败', 'Reject')}</label>
    </div>
    <Composer {...appearance} sessionId={id} capabilities={capabilities} busy={busy}
      onStop={() => setBusy(false)} queue={id === 'alpha' ? queue : []}
      findFiles={async (_, q) => files.filter(f => f.includes(q))}
      onUpload={async (_, file) => ({ id: crypto.randomUUID(), name: file.name,
        image: file.type.startsWith('image/'), thumbnail: file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined })}
      onSubmit={async message => {
        if (fail) {
          await new Promise(resolve => setTimeout(resolve, 350))
          throw new Error(t('发送失败，请检查连接', 'Send failed. Check connection.'))
        }
        if (message.mode === 'queue') update(items => [...items, { operationId: crypto.randomUUID(),
          prompt: message.prompt, attachments: message.attachments.map(a => a.name) }])
        setSubmitted(JSON.stringify(message))
        setBusy(true)
      }}
      onQueueChange={async change => update(items => items.flatMap(item =>
        item.operationId !== change.operationId ? [item] : change.action === 'edit' ? [{ ...item, prompt: change.prompt }] : []))} />
    {submitted && <output className="preview-result">{submitted}</output>}
  </>
}

function Sessions() {
  const [rows, set] = useState(sessions)
  const [selected, select] = useState('s-32')
  const [removed] = useState(() => new Map<string, SessionRecord>())
  return <SessionManager {...appearance} records={rows} selected={selected} onSelect={select} onManage={async command => {
    const row = rows.find(r => r.sessionId === command.sessionId)!
    if (command.action === 'delete') {
      const undoId = crypto.randomUUID()
      removed.set(undoId, row)
      set(rows.filter(r => r !== row))
      return { undoId, expiresAt: Date.now() + 5000 }
    }
    if (command.action === 'undo') {
      set([...rows, removed.get(command.undoId)!])
      removed.delete(command.undoId)
      return
    }
    set(rows.map(r => r !== row ? r : command.action === 'rename' ? { ...r, title: command.title } :
      command.action === 'pin' ? { ...r, pinned: command.value } : { ...r, status: command.value ? 'archived' : 'idle' }))
  }} />
}

function screen() {
  switch (view) {
    case 'composer': return <Editor />
    case 'sessions': return <Sessions />
    case 'messages': return <Messages />
    case 'gallery': return <MessageBlocks {...appearance} blocks={[{ ...blocks[4], text: t('## 基准测试结果', '## Benchmark results') }]} images={[
      { artifactId: 'a1', ref: 'latency.svg', summary: t('读取延迟', 'Read latency'), src: chart('#95a9ff', 0) },
      { artifactId: 'a2', ref: 'cache.svg', summary: t('命中率', 'Hit rate'), src: chart('#5bd1c6', 1) },
    ]} />
    case 'diff': return <DiffViewer {...appearance} patch={large ? '@@ -0,0 +1,100000 @@\n' + '+sample\n'.repeat(100000) : patch}
      files={large ? [{ path: 'sample.txt', additions: 100000, deletions: 0 }] : [
        { path: 'src/cache/index.ts', additions: 7, deletions: 3 }, { path: 'tests/cache.test.ts', additions: 2, deletions: 0 }]} />
    case 'usage': return query.has('unknown') ? <Usage {...appearance} /> :
      <Usage {...appearance} elapsedMs={78200} context={{ used: 23486, limit: 128000 }}
      quota={{ remaining: '86%', resetAt: Date.UTC(2026,11,13) }} estimate="$0.087"
      usage={{ input: 18440, output: 2844, cacheRead: 12046, cacheWrite: 760, source: 'Codex', updatedAt: Date.UTC(2026,11,12,8,32) }} />
  }
}

function Preview() {
  return <>
    <nav>
      <select aria-label={t('组件', 'Component')} value={view} onChange={e => navigate('view', e.target.value)}>
        {Object.entries(views).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
      </select>
      <button onClick={() => navigate('theme', theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? t('浅色', 'Light') : t('深色', 'Dark')}</button>
      <button onClick={() => navigate('locale', locale === 'en' ? 'zh-CN' : 'en')}>{t('English', '中文')}</button>
    </nav>
    <main data-view={view}>
      <article>
        <h1>{views[view]}</h1>
        <Suspense fallback={t('加载中…', 'Loading…')}>{screen()}</Suspense>
      </article>
    </main>
  </>
}
createRoot(document.getElementById('root')!).render(<Preview />)
