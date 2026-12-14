import { useVirtualizer, type VirtualItem } from '@tanstack/react-virtual'
import { useVisibleClock } from '@clef/desktop-ui'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import type { SessionRow } from '../ports'
import { stateLabel } from './language'
import { elapsed, states, status, timing } from './model'

const paths = {
  phone: 'M7 2h10q2 0 2 2v16q0 2-2 2H7q-2 0-2-2V4q0-2 2-2M10 18h4',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 14h12l1-14M10 10v6m4-6v6',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  running: 'M2 12h5l3-8 4 16 3-8h5',
  completed: 'M8 12l3 3 5-6M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
  failed: 'M9 9l6 6m0-6-6 6M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
  waiting: 'M12 7v5m0 4h.01M5 3h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H9l-5 3V5a2 2 0 0 1 2-2',
  review: 'M12 8v4l3 2M3 12a9 9 0 1 0 2-6L3 8M3 3v5h5',
  branch: 'M6 4v11m2 3a2 2 0 1 1-4 0 2 2 0 0 1 4 0m12-12a2 2 0 1 1-4 0 2 2 0 0 1 4 0M18 8q0 6-6 6t-6 2',
  folder: 'M3 6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  gear: 'M10 3h4l.7 2.1 2 .9 2.2-.9 2 3.7-1.6 1.6v3.2l1.6 1.6-2 3.7-2.2-.9-2 .9L14 21h-4l-.7-2.1-2-.9-2.2.9-2-3.7 1.6-1.6v-3.2L3.1 8.8l2-3.7 2.2.9 2-.9zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0m-2 5 6 6',
  right: 'M9 6l6 6-6 6', left: 'M15 6l-6 6 6 6', down: 'M6 9l6 6 6-6',
  terminal: 'M4 6l6 6-6 6m9 0h7', close: 'M6 6l12 12M18 6 6 18',
  layers: 'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  file: 'M5 2h9l5 5v15H5zM14 2v6h5M9 12h6m-6 4h6',
  box: 'M4 4h16v16H4zM4 9h16M9 9v11',
  chat: 'M4 4h16v14H9l-5 3zM8 9h8m-8 4h4',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  check: 'M5 12l5 5L20 6',
  clock: 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0'
}

export function Icon({ name, size = 16 }: { name: keyof typeof paths; size?: number }) {
  return <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>
}

export function Brand() {
  return <img alt="" width="24" height="24" src={new URL('./clef.png', import.meta.url).href}/>
}

export function Provider({ id }: { id: string }) {
  const name = ({ codex: 'Codex', claude: 'Claude' } as Record<string, string>)[id] ?? id
  return <span className="provider"><b className={id === 'claude' ? 'orange' : ''}>
    {id === 'claude' ? '✳' : <Icon name="terminal" size={14}/>}</b>{name}</span>
}

export function Badge({ state }: { state: SessionRow['state'] }) {
  const key = status(state)
  return <span className={'badge ' + key}><i className="dot" />{stateLabel(key, states[key])}</span>
}

export function Elapsed({ row }: { row: SessionRow }) {
  const ref = useRef<HTMLTimeElement>(null)
  const now = useVisibleClock(ref, timing(row))
  return <time ref={ref}>{elapsed(row, now)}</time>
}

export function showDialog(node: HTMLDialogElement | null) {
  if (!node) return
  node.showModal()
  node.querySelector<HTMLElement>('input:not([type=hidden]), textarea')?.focus()
  return () => node.close()
}

export interface ListItem { key: string; height: number; content: ReactNode }
export function Virtual({ items, className, position, follow, target }: {
  items: ListItem[]; className: string; position: { scroll?: number; measurements?: VirtualItem[] }; follow?: boolean; target?: { turnId?: string }
}) {
  const container = useRef<HTMLDivElement>(null)
  const list = useVirtualizer({
    count: items.length, getScrollElement: () => container.current,
    estimateSize: i => items[i].height, getItemKey: i => items[i].key,
    initialOffset: position.scroll ?? 0, initialMeasurementsCache: position.measurements, overscan: 3
  })
  // A partially visible turn can grow below the reading position as its details arrive.
  if (follow) list.shouldAdjustScrollPositionOnItemSizeChange = (item, _, view) => item.end <= (view.scrollOffset ?? 0)
  useLayoutEffect(() => () => {
    if (follow) position.measurements = position.scroll === undefined ? undefined : list.takeSnapshot()
  }, [list, position, follow])
  const total = list.getTotalSize()
  useLayoutEffect(() => {
    const el = container.current!
    if (follow) el.scrollTop = position.scroll ?? el.scrollHeight
  }, [total, follow, position])
  useLayoutEffect(() => {
    if (!follow) return
    const el = container.current!
    const observer = new ResizeObserver(() => { el.scrollTop = position.scroll ?? el.scrollHeight })
    observer.observe(el)
    return () => observer.disconnect()
  }, [follow, position])
  const index = target?.turnId ? items.findIndex(item => item.key === target.turnId) : -1
  useLayoutEffect(() => {
    if (index >= 0) list.scrollToIndex(index, { align: 'start' })
  }, [index, target, list])
  return <div className={className} ref={container} onScroll={e => {
    const el = e.currentTarget
    position.scroll = follow && el.scrollHeight - el.scrollTop - el.clientHeight < 4 ? undefined : el.scrollTop
  }}>
    <div style={{ height: total, position: 'relative' }}>
      {list.getVirtualItems().map(item => <div key={item.key} ref={list.measureElement} data-index={item.index}
        style={{ position: 'absolute', top: 0, width: '100%', transform: 'translateY(' + item.start + 'px)' }}>
        {items[item.index].content}
      </div>)}
    </div>
  </div>
}
