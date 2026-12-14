import { useEffect, useMemo, useState } from 'react'
import { Archive, ArchiveRestore, Check, ChevronRight, Ellipsis, Folder, GitBranch, Pencil, Pin, PinOff, Search, Trash2, Undo2, X } from 'lucide-react'
import { deletionBlock, groupSessions, type Filter, type Grouping, type Management, type SessionRecord, type Undo } from './records.ts'
import { appLocale, labels, Surface, type Appearance } from './ui.tsx'
import { VirtualList } from './virtual.tsx'
import './sessions.css'

export type { Management, SessionRecord, Undo } from './records.ts'
export interface SessionsProps extends Appearance {
  records: readonly SessionRecord[]
  selected?: string
  onSelect: (sessionId: string) => void
  onManage?: (command: Management) => Promise<Undo | void>
}

function UndoNotice({ title, undo, locale, onUndo, expire }: {
  title: string
  undo: Undo
  locale: Appearance['locale']
  onUndo: () => void
  expire: () => void
}) {
  const t = labels(locale)
  useEffect(() => {
    const timeout = setTimeout(expire, undo.expiresAt - Date.now())
    return () => clearTimeout(timeout)
  }, [undo.expiresAt, expire])
  return <div role="status" className="du-row du-undo">
    <span className="du-fill du-cut">{t('已删除', 'Deleted')} · {title}</span>
    <button onClick={onUndo}><Undo2 />{t('撤销', 'Undo')}</button>
  </div>
}

export default function SessionManager({ records, selected, onSelect, onManage, ...appearance }: SessionsProps) {
  const { locale = appLocale() } = appearance
  const t = labels(locale)
  const [query, search] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [groupBy, group] = useState<Grouping>('project')
  const [closed, collapse] = useState<string[]>([])
  const [menu, showMenu] = useState<string>()
  const [rename, edit] = useState<{ sessionId: string; title: string }>()
  const [notices, setNotices] = useState<{ row: SessionRecord; undo: Undo }[]>([])
  const [error, fail] = useState('')
  const [pending, setPending] = useState<string>()
  const rows = useMemo(() => {
    const groups = groupSessions(records, query, filter, groupBy, {
      pinned: t('置顶', 'Pinned'), main: t('主会话', 'Main'), provider: t('执行端', 'Provider'),
      delegated: t('子会话', 'Delegated'), project: t('无项目', 'No project'),
    }, locale)
    return groups.flatMap(g => [g, ...(closed.includes(g.key) ? [] : g.records)])
  }, [records, query, filter, groupBy, closed, locale])
  const duplicates = useMemo(() => {
    const names = new Map<string, number>()
    for (const row of records) names.set(row.title, (names.get(row.title) ?? 0) + 1)
    return names
  }, [records])
  const status = {
    active: t('执行中', 'Running'), waiting: t('待办', 'Waiting'), idle: t('空闲', 'Idle'),
    disconnected: t('已断开', 'Disconnected'), archived: t('已归档', 'Archived'),
  }
  const reasons = {
    busy: t('请先结束当前会话', 'End the active turn first'),
    children: t('有活动子任务', 'Active subtasks'),
    unmerged: t('工作树未合并', 'Unmerged worktree'),
  }
  function dismiss(id: string) {
    setNotices(list => list.filter(n => n.undo.undoId !== id))
  }
  async function manage(row: SessionRecord, command: Management) {
    setPending(row.sessionId)
    fail('')
    try {
      const undo = await onManage!(command)
      if (command.action === 'delete' && undo) setNotices(list => [...list, { row, undo }])
      if (command.action === 'undo') dismiss(command.undoId)
      showMenu(undefined)
      edit(undefined)
    } catch (err) {
      fail(String(err))
    } finally {
      setPending(undefined)
    }
  }
  function itemKey(i: number) {
    const item = rows[i]
    return 'records' in item ? 'group:' + item.key : 'session:' + item.sessionId
  }
  function render(i: number) {
    const row = rows[i]
    if ('records' in row) {
      const { key, name } = row
      const hidden = closed.includes(key)
      return <button key={itemKey(i)} className="du-row du-group" aria-expanded={!hidden}
        onClick={() => collapse(hidden ? closed.filter(k => k !== key) : [...closed, key])}>
        <ChevronRight />{key === 'pinned' ? <Pin /> : groupBy === 'project' ? <Folder /> : null}
        <span className="du-fill du-cut">{name}</span>{row.records.length}
      </button>
    }
    const { sessionId, title, pinned, external } = row
    const block = deletionBlock(row)
    const archived = row.status === 'archived'
    const readonly = row.origin === 'provider' && !external
    const editing = rename?.sessionId === sessionId
    const disabled = pending === sessionId
    const updated = row.updatedAt == null ? undefined : new Date(row.updatedAt)
    const today = updated?.toDateString() === new Date().toDateString()
    return <div className="du-record" key={itemKey(i)} data-id={sessionId} data-current={selected === sessionId}
      onKeyDown={e => { if (e.key === 'Escape') { showMenu(undefined); edit(undefined) } }}>
      {editing ? <form className="du-row" onSubmit={e => {
        e.preventDefault()
        void manage(row, { action: 'rename', title: rename.title.trim(), sessionId })
      }}>
        <input autoFocus onFocus={e => e.target.select()} className="du-fill" aria-label={t('新名称', 'New name')}
          value={rename.title} onChange={e => edit({ sessionId, title: e.target.value })} />
        <button disabled={disabled || !rename.title.trim()} aria-label={t('保存', 'Save')}><Check /></button>
        <button type="button" aria-label={t('取消', 'Cancel')} onClick={() => edit(undefined)}><X /></button>
      </form> : <div className="du-row">
        <button className="du-fill du-open" aria-current={sessionId === selected} title={title + ' · ' + sessionId} onClick={() => onSelect(sessionId)}>
          <span className="du-row"><i className={row.failed ? 'failed' : row.status} />
            <span className="du-fill du-cut">{title}</span>
            {duplicates.get(title)! > 1 && <small>{sessionId}</small>}
            <time className="du-muted">{updated?.toLocaleString(locale, today ?
              { hour: '2-digit', minute: '2-digit', hour12: false } : { month: 'short', day: 'numeric' }) ?? '—'}</time>
          </span>
          <span className="du-row du-muted">
            {row.parentSessionId && <GitBranch />}{row.provider}
            {external && <span>{t('外部', 'External')}</span>}
            {readonly && <span>{t('只读', 'Read only')}</span>}
            <span>{row.failed ? t('失败', 'Failed') : status[row.status]}</span>
            {row.unmerged && <b>{reasons.unmerged}</b>}
            {!!row.activeChildren && <b>{reasons.children} · {row.activeChildren}</b>}
          </span>
        </button>
        {!readonly && onManage && <button className="du-icon" aria-expanded={menu === sessionId} aria-label={t('管理', 'Manage') + ' ' + title}
          onClick={() => showMenu(menu === sessionId ? undefined : sessionId)}><Ellipsis /></button>}
      </div>}
      {menu === sessionId && !editing && <div className="du-actions du-row">
        <button onClick={() => edit({ sessionId, title })}><Pencil />{t('重命名', 'Rename')}</button>
        {!external && <>
          <button disabled={disabled} onClick={() => manage(row, { action: 'pin', sessionId, value: !pinned })}>
            {pinned ? <PinOff /> : <Pin />}{pinned ? t('取消置顶', 'Unpin') : t('置顶', 'Pin')}
          </button>
          <button disabled={disabled} onClick={() => manage(row, { action: 'archive', sessionId, value: !archived })}>
            {archived ? <ArchiveRestore /> : <Archive />}{archived ? t('取消归档', 'Unarchive') : t('归档', 'Archive')}
          </button>
          <button className="du-danger" disabled={disabled || !!block} title={block && reasons[block]}
            onClick={() => manage(row, { action: 'delete', sessionId })}><Trash2 />{t('删除', 'Delete')}</button>
          {block && <span className="du-muted">{reasons[block]}</span>}
        </>}
      </div>}
    </div>
  }
  return <Surface className="du-sessions" {...appearance}>
    <div className="du-row du-search">
      <Search /><input type="search" className="du-fill" aria-label={t('搜索会话', 'Search sessions')}
        placeholder={t('搜索名称、项目或执行端', 'Search name, project or provider')} value={query} onChange={e => search(e.target.value)} />
    </div>
    <div className="du-row du-filters">
      <select aria-label={t('筛选', 'Filter')} value={filter} onChange={e => setFilter(e.target.value as Filter)}>
        <option value="all">{t('全部会话', 'All sessions')}</option>
        <option value="attention">{t('需要关注', 'Needs attention')}</option>
        <option value="active">{status.active}</option><option value="idle">{status.idle}</option>
        <option value="archived">{status.archived}</option>
      </select>
      <select aria-label={t('分组', 'Group by')} value={groupBy} onChange={e => group(e.target.value as Grouping)}>
        <option value="project">{t('按项目', 'By project')}</option>
        <option value="origin">{t('按来源', 'By origin')}</option>
        <option value="date">{t('按日期', 'By date')}</option>
      </select>
    </div>
    {error && <div role="alert" className="du-alert">{error}</div>}
    {rows.length > 80 ? <VirtualList count={rows.length} itemKey={itemKey} render={render} />
      : rows.length ? rows.map((_, i) => render(i)) : <div className="du-empty du-muted">{t('没有匹配的会话', 'No matching sessions')}</div>}
    {notices.map(({ row, undo }) => <UndoNotice key={undo.undoId} undo={undo} locale={locale} title={row.title}
      onUndo={() => manage(row, { action: 'undo', sessionId: row.sessionId, undoId: undo.undoId })} expire={() => dismiss(undo.undoId)} />)}
  </Surface>
}
