import { alertModal } from './confirm-dialog'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useNoted } from './list-sync'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, Ellipsis, Folder, FolderOpen, GitBranch, Monitor, Plus, Search, X } from '@clef/desktop-ui'
import type { DesktopNotice, ListPatch } from '@clef/contracts'
import type { Route, SessionRow } from '../ports'
import { sessionStateLabel, type Overview } from './model'
import type { Flags } from './workspace'
import { navigationRoots, runName, sessionRoute, type Root } from './tree'
import { external } from './child-model'
import { activity, heldSections, effectiveSort, labels, moveBeforeOrAfter, projectOf, readView, sections, stamp, type ListView } from './session-list'
import { organize } from './list-sync'
import { ListMenu, menuKeys, placeMenu } from './list-menu'
import { t } from './language'

export type ListActions = {
  externalRows?:import('../ports').ExternalFeed['rows']
  activeExternalIds?: ReadonlySet<string>
  showArchived: boolean
  setShowArchived(value: boolean): void
  flags: Record<string, Flags>
  change(id: string, flags: Flags): void
  remove(id:string,external:boolean):void
  manage(row: SessionRow): void
}

function readFolders(): NonNullable<ListPatch['folders']> {
  return JSON.parse(localStorage.clefFolders || '{}')
}

type RailItem = { key: string; nested?: boolean; render(): ReactNode }

function VirtualRows({ items }: { items: RailItem[] }) {
  const container = useRef<HTMLDivElement>(null)
  const list = useVirtualizer({
    count: items.length, getScrollElement: () => container.current?.parentElement ?? null, getItemKey: i => items[i].key,
    estimateSize: () => 31, overscan: 5,
  })
  return <div ref={container} style={{ position: 'relative', height: list.getTotalSize() }}>
    {list.getVirtualItems().map(({ index, start }) => {
      const item = items[index]
      return <div key={item.key} ref={list.measureElement} data-index={index} className="rail-group" data-nested={item.nested}
        style={{ position: 'absolute', top: 0, width: '100%', transform: 'translateY(' + start + 'px)' }}>
        {item.render()}
      </div>
    })}
  </div>
}

export function SessionTree({ hold, externalRows, activeExternalIds, tree, projects, current, route, visible, navigate, manage, remove, flags, change, showArchived, setShowArchived }: ListActions & {
  hold: boolean; projects: Map<string, string>; tree: ReturnType<Overview['tree']>; current?: SessionRow; route: Route
  visible: boolean; notices: DesktopNotice[]; navigate(route: Route): void
}) {
  const [sources, toggleSources] = useState(() => localStorage.getItem('clef:show-origins') === '1')
  const [query, search] = useState<string>()
  const [view, setView] = useState(() => readView(localStorage.getItem('sessionList')))
  const [folders, setFolders] = useState(readFolders)
  const [editing, rename] = useState<string>()
  useEffect(() => {
    const refresh = () => {
      setFolders(readFolders())
      setView(readView(localStorage.sessionList))
    }
    window.addEventListener('clef:list', refresh)
    return () => window.removeEventListener('clef:list', refresh)
  }, [])
  const [now, tick] = useState(() => new Date())
  const [repos, setRepos] = useState(new Map<string, string>())
  const [context, open] = useState<string>()
  const popup = useRef<HTMLDivElement>(null)
  const drag = useRef<string>(undefined)
  let selected = current?.masterSessionId ?? route.masterSessionId ?? current?.session
  const chain = new Set<string>()
  while (selected && !chain.has(selected)) {
    chain.add(selected)
    const parent = tree.masters.get(selected)?.row?.masterSessionId
    if (!parent) break
    selected = parent
  }
  const noted = useNoted()
  const roots = useMemo(() => {
    const items = navigationRoots(tree, noted, activeExternalIds)
    const times=new Map(externalRows?.map(r=>[r.session,r.updatedAt]))
    for(const item of items)if(external(item.master))item.at=Math.max(item.at,times.get(item.id) ?? 0)
    if (showArchived) {
      for (const master of tree.masters.values()) for (const run of master.runs) for (const row of run.rows) {
        if (!flags[row.session]?.archived || row.reused) continue
        items.push({ id: row.session, title: row.title, row, route: sessionRoute(row), at: row.updatedAt ?? 0,
          creation: tree.creation.get(row.session) ?? 0, running: false, waiting: false })
      }
    }
    return items.map(item => item.id !== item.row.session && flags[item.id]?.name ?
      { ...item, title: flags[item.id].name! } : item)
  }, [tree, flags, noted, activeExternalIds, externalRows, showArchived])
  const [paths, setPaths] = useState(new Map<string,string>())
  const pathKey = JSON.stringify([...new Set([...projects.keys(),...roots.map(projectOf)])].sort())
  useEffect(()=>{
    let live = true
    void Promise.all((JSON.parse(pathKey) as string[]).map(async path=>{
      const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(path))
      return [btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+','-').replaceAll('/','_').replaceAll('=',''),path] as const
    })).then(pairs=>{ if(live) setPaths(new Map([['other',''],...pairs])) })
    return ()=>{live=false}
  },[pathKey])
  const ids = new Map([...paths].map(([id,path])=>[path,id]))
  const groupId = (path:string)=>ids.get(path) ?? path
  const { mode } = view
  const names = labels()
  const manual = effectiveSort(view) === 'manual'
  const nested = mode === 'project' || mode === 'repo' || mode === 'environment'
  useEffect(() => {
    void window.clef.showTree(visible)
  }, [visible])
  useEffect(() => {
    if (!visible) return
    tick(new Date())
    const timer = setInterval(() => tick(new Date()), 60000)
    return () => clearInterval(timer)
  }, [visible])
  useEffect(() => {
    if (mode !== 'repo' || !visible) return
    let active = true
    void window.clef.repositories().then(entries => {
      if (active) setRepos(new Map(entries))
    }, () => { if (active) setRepos(new Map()) })
    return () => { active = false }
  }, [mode, visible, projects])
  useEffect(() => {
    setView(previous => {
      const rank = new Map(previous.order.map((id,i)=>[id,i]))
      const creation = new Map([...tree.creation.keys()].map((id,i)=>[id,i]))
      // The phone app receives real sessions in insertion order, then virtual masters.
      const order = roots.slice().sort((a,b)=>Number(b.id!==b.row.session)-Number(a.id!==a.row.session) ||
        (creation.get(b.id)??0)-(creation.get(a.id)??0))
        .sort((a,b)=>(rank.get(a.id)??-1)-(rank.get(b.id)??-1)).map(r=>r.id)
      return JSON.stringify(order)===JSON.stringify(previous.order) ? previous : {...previous,order}
    })
  }, [roots,view.order,tree])
  useEffect(() => {
    const content = JSON.stringify(view)
    if (content !== localStorage.sessionList) localStorage.setItem('sessionList', content)
  }, [view])
  const name = (path: string) => folders[groupId(path)]?.name || projects.get(path) || path.split('/').at(-1) || t('无文件夹', 'No folder')
  const filter = query?.trim().toLowerCase()
  const recent=externalRows?.filter(r=>!showArchived && r.title && !tree.masters.has(r.session) &&
    (!filter || (r.driver+' '+r.title).toLowerCase().includes(filter))).sort((a,b)=>b.updatedAt-a.updatedAt) ?? []
  const matches = filter ? roots.filter(item => [item.title, name(projectOf(item)), item.row.projectId, item.row.provider,
    ...item.master?.runs.flatMap(run => [runName(run), ...run.rows.map(s => s.title)]) ?? []]
    .some(label => label?.toLowerCase().includes(filter))) : roots
  const next = sections(matches, view, flags, repos, now, item=>{
    const id=flags[item.id]?.folder
    if (!id || folders[id]?.removed) return projectOf(item)
    return paths.get(id) ?? (id.startsWith('local/') ? id : projectOf(item))
  }, showArchived)
  if(mode==='project') {
    const { groups } = next
    if(!filter) for(const [id,folder] of Object.entries(folders)) {
      if(id.startsWith('local/') && !folder.removed && !groups.some(([k])=>k===id)) groups.push([id,[]])
    }
    groups.sort(([a],[b])=>{
      const x=folders[groupId(a)],y=folders[groupId(b)]
      return Number(!!y?.pinned)-Number(!!x?.pinned)||(x?.order??0)-(y?.order??0)
    })
  }
  const scope = JSON.stringify([mode, view.sort, filter, showArchived])
  const [frozen, freeze] = useState<{ scope: string; order: typeof next }>()
  useLayoutEffect(() => {
    freeze(hold ? { scope, order: next } : undefined)
  }, [hold, scope])
  const { pins, groups, added } = hold && frozen?.scope === scope ? heldSections(frozen.order, next) : { ...next, added: [] }
  const selectedGroup = groups.find(([, items]) => items.some(item => item.id === selected))
  const reveal = selectedGroup && mode + '/' + selectedGroup[0]
  useEffect(() => {
    if (reveal) setView(v => v.folded.includes(reveal) ? { ...v, folded: v.folded.filter(key => key !== reveal) } : v)
  }, [reveal, selected])

  function update(patch: Partial<ListView>) {
    if (patch.order && frozen) freeze(undefined)
    if (patch.mode || patch.sort || patch.order) organize({ mode: patch.mode, sort: patch.sort, order: patch.order })
    setView(v => ({ ...v, ...patch }))
  }
  function move(id: string, target: string) {
    const group = [pins,...groups.map(([,items])=>items)].find(list=>list.some(item=>item.id===id))
    if(!group) return
    const keys = group.map(item=>item.id)
    const moved = moveBeforeOrAfter(keys,id,target)
    const set = new Set(keys)
    let i=0
    update({order:view.order.map(k=>set.has(k)?moved[i++]:k)})
  }
  function chat(items: Root[], index: number, pinned = false) {
    const item = items[index]
    const { id, title } = item
    const outside = external(item.master)
    const origin = outside ? t('外部发起的会话', 'Started outside Clef') : undefined
    const source = item.master?.source ?? (outside ? t('外部','External') : 'Clef')
    const prefix = sources ? (source === 'Mobile' ? t('手机','Mobile') : source) + t('：', ': ') : ''
    const state = activity(item)
    const label = item.stalled ? sessionStateLabel(item.stalled) : names[state]
    const when = stamp(item.at, now, mode === 'time' && !pinned)
    const draggable = manual && items.length > 1
    function more(anchor: HTMLElement) {
      open(id)
      placeMenu(popup.current!, anchor, 168, draggable ? 246 : 180)
      popup.current!.showPopover()
    }
    return <div className="rail-line rail-chat" key={id} data-external={outside} aria-current={selected === id} data-menu={id === context}
      onContextMenu={e => { e.preventDefault(); more(e.currentTarget) }}
      draggable={draggable} onDragStart={e => {
        drag.current = id
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain', title)
      }} onDragEnd={() => { drag.current = undefined }}
      onDragOver={e => {
        const from = items.findIndex(r => r.id === drag.current)
        if (!draggable || from < 0 || id === drag.current) return
        e.preventDefault()
        e.currentTarget.dataset.drop = from < index ? 'after' : 'before'
      }} onDragLeave={e => { delete e.currentTarget.dataset.drop }}
      onDrop={e => {
        e.preventDefault()
        delete e.currentTarget.dataset.drop
        if (draggable && drag.current && items.some(r => r.id === drag.current)) move(drag.current, id)
      }}>
      {editing === id ? <input className="rail-rename" autoFocus defaultValue={title} maxLength={80}
        aria-label={t('重命名会话', 'Rename chat')} onFocus={e => e.target.select()}
        onKeyDown={e => {
          e.stopPropagation()
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Escape') { e.currentTarget.value = ''; rename(undefined) }
          if (e.key === 'Enter') e.currentTarget.blur()
        }} onBlur={e => {
          const name = e.currentTarget.value.trim()
          if (name && name !== title) {
            if (id!==item.row.session) change(id,{...flags[id],name})
            else {
              const failed = () => alertModal({ title: t('重命名失败', 'Rename failed') })
              void window.clef.nameSession(id,name).then(result=>{
                if (result.status==='accepted') change(id,{...flags[id],name:undefined})
                else void failed()
              }, failed)
            }
          }
          rename(undefined)
        }}/> : <button title={prefix + title + (origin && !prefix ? ' · ' + origin : '')} aria-label={[prefix + title, origin, label, when].filter(Boolean).join(' · ')}
        onClick={() => navigate(item.route)}><span className="clip">{prefix && <span className="rail-source">{prefix}</span>}{title}</span>
        {flags[id]?.archived && <small>{t('已归档', 'Archived')}</small>}
        <span className="rail-stamp" data-state={item.stalled ? 'waiting' : state}>{item.stalled ? label : state === 'idle' ? when : state === 'running' ? <i className="rail-spinner" role="status" aria-label={label}/> : label}</span>
      </button>}
      <button aria-haspopup="menu" aria-label={title + t('的更多操作', ' actions')}
        onClick={e => more(e.currentTarget.parentElement!)}><Ellipsis size={16}/></button>
    </div>
  }
  const externalHeader = () => <div className="rail-line rail-folder"><button aria-expanded={!view.folded.includes('external')} onClick={()=>
        update({folded:view.folded.includes('external')?view.folded.filter(k=>k!=='external'):[...view.folded,'external']})}>
        <Monitor size={15}/><span className="clip">{t('外部会话','External chats')}</span>
        {view.folded.includes('external')?<ChevronRight size={12}/>:<ChevronDown size={12}/>}</button></div>
  const externalRowsShown = filter || !view.folded.includes('external') ? recent : []
  const externalChat = (row: typeof recent[number]) => <div key={row.session} className="rail-line rail-chat"
        data-external="true" aria-current={selected===row.session}><button title={flags[row.session]?.name || row.title}
        onClick={()=>navigate({panel:'master',masterSessionId:row.session,externalTitle:row.title})}>
        <span className="clip"><span className="rail-source">{row.driver==='claude'?'Claude':row.driver==='agy'?'Antigravity':'Codex'} · </span>{flags[row.session]?.name || row.title}</span>
        <span className="rail-stamp" data-state={row.running?'running':'idle'}>{row.running?<i className="rail-spinner" role="status"/>:stamp(row.updatedAt,now,false)}</span>
      </button></div>
  const section = nested && groups.length && !filter ? <div className="list-section">{names[mode]}</div> :
    mode === 'none' && pins.length && groups.length ? <div className="list-section">{t('全部会话', 'All sessions')}</div> : null
  const foldersShown = groups.map(([id, items]) => {
      const key = mode + '/' + id
      const shown = !!filter || mode === 'none' || !view.folded.includes(key)
      const icon = mode === 'repo' ? <GitBranch size={15}/> : mode === 'environment' ? <Monitor size={15}/> :
        shown && id ? <FolderOpen size={15}/> : <Folder size={15}/>
      const label = mode === 'project' ? name(id) : mode === 'repo' ? id.split('/').at(-1) || t('无仓库','No repository') :
        names[id as keyof typeof names]
      const header = mode === 'none' ? undefined : () => <div className={nested ? 'rail-line rail-folder' : 'list-section'}>
          <button aria-expanded={shown} aria-disabled={!!filter} title={(mode === 'project' || mode === 'repo') && id ? id : label} onClick={() => {
            if (!filter) update({ folded: shown ? [...view.folded, key] : view.folded.filter(k => k !== key) })
          }}>{nested && icon}<span className="clip">{label}</span>
            {shown ? <ChevronDown size={12}/> : <ChevronRight size={12}/>}
          </button>
          {mode === 'project' && !id.startsWith('local/') && <button aria-label={t('新聊天 · ', 'New chat · ') + label}
            onClick={() => navigate({ panel: 'new', projectId: id })}><Plus size={15}/></button>}
        </div>
      return { key, header, rows: shown ? items : [] }
  })
  const items: RailItem[] = []
  function addRows(rows: Root[], pinned = false, indent = false) {
    rows.forEach((row, i) => items.push({ key: 'chat/' + row.id, nested: indent, render: () => chat(rows, i, pinned) }))
  }
  addRows(pins, true)
  if (recent.length) items.push({ key: 'external', render: externalHeader })
  for (const row of externalRowsShown) items.push({ key: 'external/' + row.session, render: () => externalChat(row) })
  if (section) items.push({ key: 'section', render: () => section })
  for (const group of foldersShown) {
    if (group.header) items.push({ key: group.key, render: group.header })
    addRows(group.rows, false, nested)
  }
  addRows(added)
  const peers = [added, pins, ...groups.map(([, items]) => items)].find(items => items.some(r => r.id === context)) ?? []
  const position = peers.findIndex(r => r.id === context)
  const target = peers[position]
  const flag = target && (flags[target.id] ?? {})
  return <div className="tree-scroll session-list" onScroll={() => popup.current?.hidePopover()}>
    <div className="tree-heading list-heading">
      {filter ? t('搜索结果', 'Results') : pins.length ? t('置顶', 'Pinned') : t('会话', 'Sessions')}
      <span className="stretch"/>
      <button className="rail-origin" aria-label={t('显示会话来源','Show conversation sources')} title={t('显示会话来源','Show conversation sources')} aria-pressed={sources}
        onClick={() => { localStorage.setItem('clef:show-origins', sources ? '0' : '1'); toggleSources(!sources) }}>
        <Monitor size={14}/>
      </button>
      <button className="list-search" aria-label={t('搜索列表', 'Search list')} aria-expanded={query !== undefined}
        onClick={() => search(query === undefined ? '' : undefined)}>{query === undefined ? <Search size={14}/> : <X size={14}/>}</button>
      <ListMenu view={view} change={update} {...{ showArchived, setShowArchived }}/>
    </div>
    {query !== undefined && <label className="rail-search"><Search size={14}/>
      <input type="search" autoFocus aria-label={t('搜索历史会话', 'Search history')} value={query}
        placeholder={t('搜索会话或项目', 'Sessions or projects')} onChange={e => search(e.target.value)}
        onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); search(undefined) } }}/></label>}
    {items.length > 80 ? <VirtualRows items={items}/> : <>
      {!!pins.length && <div className="rail-pins">{pins.map((_, i) => chat(pins, i, true))}</div>}
      {!!recent.length && <section className="rail-group">{externalHeader()}{externalRowsShown.map(externalChat)}</section>}
      {!items.length && <small className="tree-empty">{filter ? t('没有匹配的会话', 'No matches') : t('暂无会话', 'No sessions')}</small>}
      {section}
      {foldersShown.map(({ key, header, rows }) => <section className="rail-group" key={key} data-nested={nested}>
        {header?.()}{rows.map((_, i) => chat(rows, i))}
      </section>)}
      {added.map((_, i) => chat(added, i))}
    </>}
    <div ref={popup} popover="auto" role="menu" className="list-menu row-menu" onKeyDown={menuKeys}
      onClick={e => { if ((e.target as HTMLElement).closest('button')) popup.current?.hidePopover() }}
      onToggle={e => {
        if (e.newState === 'closed') open(undefined)
        else popup.current?.querySelector('button')?.focus()
      }}>
      {target && <>
        <button role="menuitem" onClick={() => rename(target.id)}>{t('重命名','Rename')}</button>
        <button role="menuitem" onClick={() => change(target.id, { ...flag, pinned: !flag.pinned })}>
          {flag.pinned ? t('取消置顶', 'Unpin') : t('置顶', 'Pin')}</button>
        {manual && peers.length > 1 && <>
          <button role="menuitem" disabled={!position} onClick={() => move(target.id, peers[position-1].id)}>{t('上移', 'Move up')}</button>
          <button role="menuitem" disabled={position === peers.length - 1} onClick={() => move(target.id, peers[position+1].id)}>{t('下移', 'Move down')}</button><hr/>
        </>}
        {(target.id === target.row.session || flag.archived) && <button role="menuitem" onClick={() => manage(target.row)}>{t('会话管理', 'Manage session')}</button>}
        <button role="menuitem" className="failed" onClick={()=>remove(target.id,target.id!==target.row.session)}>{t('永久删除','Delete permanently')}</button>
        <button role="menuitem" onClick={() => change(target.id, { ...flag, archived: !flag.archived })}>{flag.archived ? t('取消归档', 'Unarchive') : t('归档', 'Archive')}</button>
      </>}
    </div>
  </div>
}
