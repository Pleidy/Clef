import { useLayoutEffect, useRef, useState } from 'react'
import {
  ChevronRight, Command, Inbox, Layers, LayoutGrid, PanelLeft, PanelsTopLeft,
  Search, Settings, SquarePen, SquareTerminal, Tag
} from '@clef/desktop-ui'
import type { SessionRow } from '../ports'
import type { Selection } from './shell'
import { runName, sessionRoute } from './tree'
import { t } from './language'
import { showDialog } from './ui'
import './commands.css'

type Item = { icon: typeof Search; label: string; hint?: string; key?: string; count?: number; run(): void }

export default function Palette({ master, run, current, rows, last, navigate, needs, create, close, collapse }: Selection & {
  current?: SessionRow; rows: SessionRow[]; last?: SessionRow; needs: number
  create(batch?: boolean): void; close(): void; collapse(): void
}) {
  const [query, setQuery] = useState('')
  const [index, select] = useState(0)
  const selected = useRef<HTMLButtonElement>(null)
  const context: Item[] = []
  if (master && run) context.push(
    { icon: Layers, label: t('打开主会话', 'Open master session'), hint: master.title,
      run: () => navigate({ panel: 'master', masterSessionId: master.id, runId: run.run }) },
  )
  if (current) context.push({ icon: Search, label: t('搜索当前会话', 'Search this session'), hint: current.title, key: 'F',
    run: () => navigate({ panel: 'search', sessionId: current.session }) })
  const commands: Item[] = [
    { icon: SquarePen, label: t('新聊天', 'New chat'), key: 'N', run: () => create() },
    { icon: Search, label: t('全局搜索', 'Global search'), key: 'K', run: () => navigate({ panel: 'search' }) },
    { icon: PanelsTopLeft, label: t('全局实时', 'Live view'), run: () => navigate({ panel: 'live' }) },
    { icon: Inbox, label: t('需要你', 'Needs you'), count: needs, run: () => navigate({ panel: 'inbox' }) },
    { icon: Settings, label: t('设置', 'Settings'), key: ',', run: () => navigate({ panel: 'settings' }) },
    { icon: LayoutGrid, label: t('会话总览', 'Overview'), run: () => navigate({ panel: 'home' }) },
    { icon: SquareTerminal, label: t('终端', 'Terminal'), run: () => navigate({ panel: 'terminal' }) },
    { icon: PanelLeft, label: t('切换侧边栏', 'Toggle sidebar'), key: 'B', run: collapse }
  ]
  if (last) commands.push({ icon: SquareTerminal, label: t('单会话', 'Session'), hint: last.title, run: () => navigate(sessionRoute(last)) })
  const term = query.toLowerCase().trim()
  const matches = (item: Item) => item.label.toLowerCase().includes(term)
  const local = context.filter(matches)
  const items = [...local, ...commands.filter(matches)]
  if (term) for (const row of rows) {
    if (row.title.toLowerCase().includes(term)) items.push({ icon: SquareTerminal, label: row.title, hint: row.provider,
      run: () => navigate(sessionRoute(row)) })
  }
  useLayoutEffect(() => { selected.current?.scrollIntoView({ block: 'nearest' }) }, [index, query])
  function execute(item: Item) {
    close()
    item.run()
  }
  return <dialog ref={showDialog} className="palette" aria-label={t('命令面板', 'Command palette')} onCancel={close}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || !items.length) return
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault()
        select((index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length)
      } else if (event.key === 'Enter' && items[index]) {
        event.preventDefault()
        execute(items[index])
      }
    }}>
    <header><Command size={18}/><input autoFocus placeholder={t('搜索命令或会话…', 'Search commands or sessions…')}
      value={query} onChange={e => { setQuery(e.target.value); select(0) }}
      aria-controls="command-list" aria-activedescendant={items[index] ? 'command-' + index : undefined}/>
      <button onClick={close} aria-label={t('关闭', 'Close')}><kbd>Esc</kbd></button>
    </header>
    <div id="command-list">
      {!!local.length && master && run && <div><Layers size={14}/><span className="clip">{master.title}</span><ChevronRight size={12}/><span className="clip">{runName(run)}</span></div>}
      {items.map(({ icon: Icon, label, hint, count, key }, i) => <section key={i}>
        {i === local.length && <div>Clef</div>}
        <button id={'command-' + i} ref={i === index ? selected : undefined} aria-current={i === index}
          onFocus={() => select(i)} onMouseMove={() => select(i)} onClick={() => execute(items[i])}>
          <Icon size={17}/><span className="clip">{label}</span>{hint && <small className="clip">{hint}</small>}
          {!!count && <Tag tone="count">{count}</Tag>}<span className="stretch"/>
          {i === index ? <kbd>↵</kbd> : key && <><kbd>⌘</kbd><kbd>{key}</kbd></>}
        </button>
      </section>)}
      {!items.length && <div>{t('没有匹配项', 'No matches')}</div>}
    </div>
    <footer><Command size={14}/>{t('命令面板', 'Command palette')}<kbd>⌘</kbd><kbd>/</kbd><span className="stretch"/>
      <kbd>↑</kbd><kbd>↓</kbd>{t('选择', 'Select')}<kbd>↵</kbd>{t('执行', 'Run')}</footer>
  </dialog>
}
