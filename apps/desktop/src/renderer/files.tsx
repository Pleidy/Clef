import { Fragment, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  ArrowLeft, ChevronDown, ChevronRight, Ellipsis, ExternalLink, FileCode, Folder, FolderOpen, GitBranch,
  Highlight, LockKeyhole, Search as SearchIcon, SquareTerminal, Tag, X,
} from '@clef/desktop-ui'
import type { SessionRow } from '../ports'
import type { View } from './model'
import './files.css'
import type { FilePage, SearchHit, TurnChanges } from '@clef/contracts'
import { turnFile } from './turn-files'
import { perform, useTask } from './actions'
import { t } from './language'

const api = window.clef
type Target = { sessionId: string; turnId: string }
type Editors = Extract<FilePage['result'], { kind: 'editors.list' }>['editors']

export function useSearch(term: string, offset: number, visible: boolean, sessionId?: string, target?: Target) {
  const [page, setPage] = useState<Extract<FilePage['result'], { kind: 'search' }>>()
  const [error, fail] = useState('')
  const lastResult = useRef(0)
  useLayoutEffect(() => {
    lastResult.current = 0
    setPage(undefined)
    fail('')
  }, [term, sessionId, target?.sessionId, target?.turnId, offset])
  useEffect(() => {
    let active = true
    const text = term.trim()
    if (!visible || !text || Date.now() - lastResult.current < 5000) return
    const timer = setTimeout(async () => {
      try {
        const result = await api.fileQuery({ ...(target ? { kind: 'files.search', ...target } : { kind: 'search', sessionId }), text, offset, limit: 30 })
        if (!active) return
        if (result.kind === 'search') {
          lastResult.current = Date.now()
          setPage(result)
          fail('')
        }
        if (result.kind === 'error') fail(result.reason)
      } catch { if (active) fail(t('搜索失败', 'Search failed')) }
    }, 180)
    return () => { active = false; clearTimeout(timer) }
  }, [term, visible, sessionId, target?.sessionId, target?.turnId, offset])
  return { page, error }
}

function Search({ target, open }: { target: Target; open(hit: SearchHit): void }) {
  const [term, setTerm] = useState('')
  const [offset, setOffset] = useState(0)
  const { page, error } = useSearch(term, offset, true, undefined, target)
  const sources = {
    title: t('标题', 'Title'), prompt: t('提问', 'Prompt'), reply: t('回答', 'Reply'),
    tool: t('工具', 'Tool'), path: t('路径', 'Path'), file: t('文件', 'File'),
  }
  return <>
    <input type="search" className="wide" autoFocus value={term} onKeyDown={event => {
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
        event.preventDefault()
        const dialog = event.currentTarget.closest('dialog')
        if (dialog) dialog.requestClose()
        else setTerm('')
      }
    }}
      placeholder={t('搜索文件名或内容', 'Search files or content')}
      onChange={e => { setTerm(e.target.value); setOffset(0) }}/>
    {term.trim() && <div className="results">
      {error || (!page ? t('正在搜索…', 'Searching…') : page.hits.length === 0 && t('没有匹配项', 'No matches'))}
      {page?.hits.map((hit, i) => <button type="button" key={i} onClick={() => { open(hit); setTerm(''); setOffset(0) }}>
        <small>{hit.path ?? hit.sessionId} · {sources[hit.source]} · {hit.line}:{hit.column}</small>
        <span>{hit.before}<mark>{hit.match}</mark>{hit.after}</span>
      </button>)}
      <Pages offset={offset} more={page?.more} change={setOffset}/>
    </div>}
  </>
}

function Pages({ offset, more, change }: { offset: number; more?: boolean; change(n: number): void }) {
  return <div className="row">
    {!!offset && <button onClick={() => change(offset - 30)}>{t('上一页', 'Previous')}</button>}
    {more && <button onClick={() => change(offset + 30)}>{t('下一页', 'Next')}</button>}
  </div>
}

export type FileLocation = { path?: string; line?: number; turnId?: string }
type Browse = (file?: FileLocation) => void

function Stats({ changes, path }: { changes?: TurnChanges; path: string }) {
  const entry = changes?.files.find(f => f.path === path)
  return entry && <span className="file-stats">
    {!!entry.additions && <span className="completed">+{entry.additions}</span>}
    {!!entry.deletions && <span className="failed">−{entry.deletions}</span>}
  </span>
}

function Preview({ path, target, line, open }: { open(): void; path: string; target: Target; line?: number }) {
  const [offset, setOffset] = useState(0)
  const [next, setNext] = useState<number | null>(null)
  const [text, setText] = useState('')
  const [decoder] = useState(() => new TextDecoder())
  const [binary, setBinary] = useState(false)
  const [error, fail] = useState('')
  useEffect(() => {
    let active = true
    void api.fileQuery({ kind: 'files.read', ...target, path, offset }).then(result => {
      if (!active) return
      if (result.kind === 'error') return fail(result.reason)
      if (result.kind !== 'files.read') return
      const content = decoder.decode(Uint8Array.from(atob(result.data), c => c.charCodeAt(0)), { stream: result.nextOffset !== null })
      if (content.includes('\0')) return setBinary(true)
      setText(value => value + content)
      setNext(result.nextOffset)
    }, () => { if (active) fail(t('读取失败', 'Unable to read file')) })
    return () => { active = false }
  }, [offset, target.sessionId, target.turnId, path, decoder])
  if (binary) return <p>{t('二进制文件', 'Binary file')} <button onClick={open}>{t('打开', 'Open')}</button></p>
  if (error) return <p role="alert">{error}</p>
  return <CodePreview {...{ text, path, line, offset, next, setOffset }}/>
}

export function CodePreview({ text, path, line, offset, next = null, setOffset, position }: {
  position?: { top: number; left: number }
  text: string; path: string; line?: number; offset?: number; next?: number | null; setOffset?(offset: number): void
}) {
  const container = useRef<HTMLDivElement>(null)
  const lines = useMemo(() => text.split(/\r?\n/), [text])
  const list = useVirtualizer({ count: lines.length, getScrollElement: () => container.current, estimateSize: () => 21, paddingStart: 10, paddingEnd: 10 })
  useLayoutEffect(() => {
    if (position) container.current?.scrollTo(position.left, position.top)
    else if (line && line <= lines.length) list.scrollToIndex(line - 1, { align: 'center' })
    else if (line && next !== null) setOffset?.(next)
  }, [line, lines, list, next])
  const extension = path.split('.').at(-1)!.toLowerCase()
  const language = ({ ts: 'TypeScript', tsx: 'TypeScript JSX', js: 'JavaScript', jsx: 'JavaScript JSX', py: 'Python', md: 'Markdown' } as Record<string, string>)[extension] ?? extension.toUpperCase()
  return <>
    <div className="preview" role="region" aria-label={path} tabIndex={0} ref={container}>
      <div style={{ height: list.getTotalSize() }}>
        <Suspense>
          {list.getVirtualItems().map(({ index, start }) => <div key={index} data-active={line === index + 1}
            style={{ transform: 'translateY(' + start + 'px)' }}>
            <i>{index + 1}</i><Highlight text={lines[index]} language={extension}/>
          </div>)}
        </Suspense>
      </div>
    </div>
    <footer>{language}<i/>UTF-8<span className="stretch"/>
      {line && t('第 ' + line + ' 行，', 'Line ' + line + (next === null ? ' of ' : ', '))}
      {next === null ? t('共 ' + lines.length + ' 行', String(lines.length) + (line ? '' : ' lines')) :
        <button disabled={next === offset} onClick={() => setOffset?.(next)}>{t('继续读取', 'Load more')}</button>}
    </footer>
  </>
}

function Editor({ target, file }: { target: Target; file?: FileLocation }) {
  const [editors, setEditors] = useState<Editors>([])
  const { run, message, setMessage } = useTask()
  useEffect(() => {
    void api.fileQuery({ kind: 'editors.list' }).then(result => {
      if (result.kind === 'editors.list') setEditors(result.editors)
    }, () => setMessage(t('无法检测编辑器', 'Could not detect editors')))
  }, [])
  return <>
    <label className="file-editor" title={t('用编辑器打开', 'Open in editor')}>
      {file ? <><ExternalLink size={14}/>{t('用编辑器打开', 'Open in editor')}<ChevronDown size={13}/></> : <Ellipsis size={17}/>}
      <select aria-label={file ? t('打开方式', 'Open with') : t('打开项目', 'Open project')} value="" onChange={e => {
        const editor = e.target.value as Editors[number]['id']
        void run(async () => { await perform({ kind: 'editor.open', editor, ...target, path: file?.path, line: file?.line }) })
      }}><option value="" disabled>{editors.length ? t('用编辑器打开…', 'Open in editor…') : t('未检测到编辑器', 'No editor detected')}</option>
        {editors.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}</select>
    </label>
    {message && <output>{message}</output>}
  </>
}

function Directory({ target, dir, selected, changes, open }: {
  target: Target; dir?: string; selected?: string; changes?: TurnChanges; open(path: string): void
}) {
  const [offset, setOffset] = useState(0)
  const [page, setPage] = useState<Extract<FilePage['result'], { kind: 'files.list' }>>()
  const [error, fail] = useState('')
  const [expanded, set] = useState(new Set<string>())
  useEffect(() => {
    let active = true
    setPage(undefined)
    fail('')
    void api.fileQuery({ kind: 'files.list', ...target, path: dir, offset, limit: 30 }).then(result => {
      if (!active) return
      if (result.kind === 'files.list') setPage(result)
      if (result.kind === 'error') fail(result.reason)
    }, () => { if (active) fail(t('读取目录失败', 'Could not list files')) })
    return () => { active = false }
  }, [dir, target.sessionId, target.turnId, offset])
  useEffect(() => {
    const child = page?.entries.find(item => selected?.startsWith(item.path + '/'))
    if (child) set(old => new Set(old).add(child.path))
  }, [selected, page])
  return <div className="file-directory">
    {error || (page && !page.entries.length && <small>{t('目录为空', 'Empty folder')}</small>)}
    {page?.entries.map(({ path, kind }) => {
      const name = path.split('/').at(-1)
      const show = expanded.has(path)
      return kind === 'directory' ? <Fragment key={path}>
        <button title={path} aria-expanded={show} onClick={() => {
          const next = new Set(expanded)
          if (show) next.delete(path)
          else next.add(path)
          set(next)
        }}>
          {show ? <><ChevronDown size={13}/><FolderOpen size={15}/></> : <><ChevronRight size={13}/><Folder size={15}/></>}
          <span className="clip">{name}</span>
        </button>
        {show && <Directory dir={path} target={target} selected={selected} changes={changes} open={open}/>}
      </Fragment> :
      <button key={path} title={path} aria-current={selected === path} onClick={() => open(path)}>
        <FileCode size={14}/><span className="clip">{name}</span><Stats path={path} changes={changes}/>
      </button>
    })}
    <Pages offset={offset} more={page?.more} change={setOffset}/>
  </div>
}

export function FilePreview({ row, view, file, browse }: { row: SessionRow; view?: View; file: FileLocation; browse: Browse }) {
  const { turnId = row.turnId, line } = file
  const path = file.path!
  const target = { sessionId: row.session, turnId }
  const { message, run } = useTask()
  const parts = path.split('/')
  const open = () => api.openLink(turnFile(row.projectId, path).href)
  return <div className="file-preview" onKeyDown={e => { if (e.key === 'Escape') browse() }}>
    <div className="file-path">
      <button onClick={() => browse({ turnId })}>
        <span><FolderOpen size={16}/>{(row.projectRoot ?? row.projectId).split('/').at(-1)}</span>
        <span><ArrowLeft size={16}/>{t('文件', 'Files')}</span>
      </button>
      <div className="file-parts" title={path}>
        {parts.map((part, i) => <Fragment key={i}><ChevronRight size={13}/><span className="clip">{part}</span></Fragment>)}
      </div>
      <Editor target={target} file={file}/>
      <details>
        <summary aria-label={t('文件操作', 'File actions')}><Ellipsis size={17}/></summary>
        <div className="shell-pop"><button onClick={() => browse({ turnId })}>{t('返回文件', 'Back to files')}</button>
          <button onClick={() => browse()}>{t('返回会话', 'Back to conversation')}</button></div>
      </details>
      <button aria-label={t('关闭文件', 'Close file')} onClick={() => browse()}><X size={16}/></button>
    </div>
    <small>{row.branch && <><GitBranch size={14}/><span className="clip">{row.branch}</span><i/></>}
      <SquareTerminal size={14}/><span className="clip">{row.title}</span>
    </small>
    <div className="file-code">
      <header><FileCode size={16}/><b className="clip">{parts.at(-1)}</b><Tag><LockKeyhole size={12}/>{t('只读', 'Read-only')}</Tag>
        <span className="stretch"/><Stats path={path} changes={view?.turns.get(turnId)?.changes}/><i/>
        <button onClick={open}><ExternalLink size={14}/>{t('打开', 'Open')}</button>
        <button onClick={() => run(async () => { await perform({ kind: 'file.reveal', ...target, path }) })}>
          <FolderOpen size={14}/>{t('在访达中显示', 'Show in Finder')}</button>
      </header>
      {message && <output>{message}</output>}
      <Preview open={open} key={turnId + '/' + path} path={path} target={target} line={line}/>
    </div>
  </div>
}

export function Files({ target, row, initial, file, changes, openFile }: {
  target: Target; row: SessionRow; initial?: string; file?: FileLocation; changes?: TurnChanges; openFile?(href: string): void
}) {
  const [local, select] = useState<FileLocation | undefined>(initial ? { path: initial } : undefined)
  function open(path?: string, line?: number) {
    const next = { path, line, turnId: target.turnId }
    if (openFile && path) openFile(turnFile(row.projectId, path).href + (line ? '#L' + line : ''))
    else select(next)
  }
  return <>
    <div className="file-browser">
      <div className="file-search"><SearchIcon size={15}/><Search target={target} open={hit => open(hit.path, hit.line)}/></div>
      <div className="file-root"><FolderOpen size={16}/><b className="clip">{(row.projectRoot ?? row.projectId).split('/').at(-1)}</b>
        <span className="stretch"/><Editor target={target}/>
      </div>
      {row.branch && <small><GitBranch size={13}/>{row.branch}</small>}
      <div className="results"><Directory target={target} selected={file?.path ?? local?.path} changes={changes} open={open}/></div>
    </div>
    {local?.path && <FilePreview row={row} file={local} browse={select}/>}
  </>
}
