import { FindText, Reveal, ReadingPosition, useReading } from './reading'
import { useVirtualizer, type VirtualItem } from '@tanstack/react-virtual'
import { ArrowUp, useVisibleClock } from '@clef/desktop-ui'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { SessionRow } from '../ports'
import { stateLabel, t } from './language'
import { elapsed, states, status, timing, type SessionTiming } from './model'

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

export function Elapsed({ row }: { row: SessionTiming }) {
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

export interface ListItem { live?:boolean; reply?: boolean; activity?: boolean; questions?: string[]; search?(): string[]; key: string; height: number; content: ReactNode }
export function Virtual({ reading, load, earlier, before, items, className, position, follow, target, arrivals }: {
  reading?: boolean; load?(): void; earlier?():void; before?:number; items: ListItem[]; className: string; arrivals?: { replies: string[]; requests: Set<string> }
  position: { scroll?: number; measurements?: VirtualItem[]; cursor?: { reply?: string; requests: Set<string> } }; follow?: boolean; target?: { turnId?: string }
}) {
  const container = useRef<HTMLDivElement>(null)
  const [away, show] = useState(position.scroll !== undefined)
  const keep = useRef(new Set<string>())
  const live = items.findLast(item=>item.live)?.key
  const lastLive = useRef(live)
  const anchor = useRef<{node:HTMLElement;top:number}>(undefined)
  function remember(node:HTMLElement) {
    anchor.current = {node,top:node.getBoundingClientRect().top}
  }
  function align(el:HTMLDivElement) {
    const mark = anchor.current
    if (!mark?.node.isConnected) { el.scrollTop = el.scrollHeight; return }
    const offset = el.scrollTop + mark.node.getBoundingClientRect().top - mark.top
    if (offset < 0) {
      const list = el.firstElementChild as HTMLElement
      list.style.marginTop = (parseFloat(list.style.marginTop || '0') - offset) + 'px'
    } else if (offset > el.scrollHeight-el.clientHeight) {
      el.style.paddingBottom = parseFloat(getComputedStyle(el).paddingBottom)+offset+el.clientHeight-el.scrollHeight+'px'
    }
    el.scrollTop = Math.max(0,offset)
  }
  useLayoutEffect(()=>{
    if (lastLive.current && lastLive.current!==live && position.scroll!==undefined) keep.current.add(lastLive.current)
    lastLive.current=live
    if (live) {
      anchor.current=undefined
      const list = container.current!.firstElementChild as HTMLElement
      list.style.marginTop=''
    }
  },[live,position])
  const previous = useRef(position.scroll ?? 0)
  function rememberLatest() {
    if (arrivals) position.cursor ??= { reply: arrivals.replies.at(-1), requests: arrivals.requests }
  }
  useLayoutEffect(() => {
    if (position.scroll !== undefined && items.length) rememberLatest()
  })
  function pause(el: HTMLDivElement) {
    if (!follow) return
    anchor.current=undefined
    if (items.at(-1)?.key.endsWith('/plan') || el.querySelector('.checklist + .segment .running-line')) {
      const bounds=el.getBoundingClientRect()
      for (const block of el.querySelectorAll<HTMLElement>('.turn-process .du-block')) {
        const rect=block.getBoundingClientRect()
        if (rect.bottom>bounds.top && rect.top<bounds.bottom) { remember(block); break }
      }
    }
    rememberLatest()
    position.scroll = el.scrollTop
    if(earlier) {
      const row=list.getVirtualItemForOffset(el.scrollTop)
      if(row)readingRow.current={key:row.key,inset:el.scrollTop-row.start}
    }
    show(el.scrollHeight > el.clientHeight)
  }
  function latest() {
    const el = container.current!
    anchor.current=undefined
    position.cursor = position.scroll = undefined
    el.style.paddingBottom = ''
    el.scrollTop = el.scrollHeight
    previous.current = el.scrollTop
    show(false)
  }
  const list = useVirtualizer({
    count: items.length, getScrollElement: () => container.current,
    estimateSize: i => items[i].height, getItemKey: i => items[i].key,
    initialOffset: position.scroll ?? 0, initialMeasurementsCache: position.measurements, overscan: 3
  })
  // A partially visible turn can grow below the reading position as its details arrive.
  if (follow) list.shouldAdjustScrollPositionOnItemSizeChange = (item, _, view) => !earlier && item.end <= (view.scrollOffset ?? 0)
  useLayoutEffect(() => () => {
    if (follow) position.measurements = position.scroll === undefined ? undefined : list.takeSnapshot()
  }, [list, position, follow])
  const total = list.getTotalSize()
  const readingRow=useRef<{key:VirtualItem['key']; inset:number}>(undefined)
  useLayoutEffect(() => {
    const el = container.current!
    if (!follow) return
    const row=readingRow.current
    if (earlier && position.scroll!==undefined && row) {
      const point=list.measurementsCache.find(item=>item.key===row.key)
      if(point)position.scroll=point.start+row.inset
    }
    el.style.paddingBottom = ''
    const mark=anchor.current
    if (position.scroll !== undefined && mark?.node.isConnected)
      position.scroll=Math.max(0,el.scrollTop+mark.node.getBoundingClientRect().top-mark.top)
    if (position.scroll === 0 && el.scrollHeight <= el.clientHeight) position.scroll = position.cursor = undefined
    if (position.scroll !== undefined && position.scroll + el.clientHeight > el.scrollHeight) {
      const bottom = parseFloat(getComputedStyle(el).paddingBottom)
      el.style.paddingBottom = bottom + position.scroll + el.clientHeight - el.scrollHeight + 'px'
    }
    if (position.scroll === undefined) align(el)
    else el.scrollTop = position.scroll
    previous.current = el.scrollTop
    show(position.scroll !== undefined && el.scrollHeight - el.clientHeight - el.scrollTop > 40)
  }, [total, follow, position])
  useLayoutEffect(() => {
    if (!follow) return
    const el = container.current!
    const observer = new ResizeObserver(() => {
      if (position.scroll === undefined) align(el)
      previous.current = el.scrollTop
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [follow, position])
  useLayoutEffect(() => {
    if (!before || !earlier) return
    const el = container.current!
    const observer = new ResizeObserver(() => {
      if (el.clientHeight && el.scrollHeight <= el.clientHeight) {
        observer.disconnect()
        earlier()
      }
    })
    observer.observe(el)
    observer.observe(el.firstElementChild!)
    return () => observer.disconnect()
  }, [before])
  const index = target?.turnId ? items.findIndex(item => item.key === target.turnId) : -1
  useLayoutEffect(() => {
    if (index >= 0) {
      list.scrollToIndex(index, { align: 'start' })
      pause(container.current!)
    }
  }, [index, target, list])
  const reader = useReading(items, container, !!reading, i => {
    list.scrollToIndex(i, { align: 'start' })
    pause(container.current!)
  }, offset => {
    if (offset == null) return latest()
    const el = container.current!
    el.scrollTop = offset
    pause(el)
  }, load)
  const lastReply = items.findLastIndex(item => item.reply)
  const cursor = position.cursor
  const count = away && arrivals && cursor ? arrivals.replies.length - 1 -
    (cursor.reply ? arrivals.replies.lastIndexOf(cursor.reply) : -1) +
    [...arrivals.requests].filter(id => !cursor.requests.has(id)).length : 0
  const latestLabel = t('回到最新', 'Back to latest')
  return <>{reader.controls}<div className={className} ref={container}
    onWheelCapture={e => {
      if (e.deltaY < 0 && e.currentTarget.scrollTop > 0) pause(e.currentTarget)
      if (e.deltaY < 0 && e.currentTarget.scrollTop < 160) earlier?.()
    }}
    onClickCapture={e => {
      const target=e.target as Element
      if (target.closest('details > summary, .running-toggle, .step-row, .more-steps, .segment-summary, .round-summary, .turn-files button, .handoff-toggle[aria-expanded=false]')) pause(e.currentTarget)
      const segment=target.closest('.running-toggle')?.closest<HTMLElement>('.segment')
      if (segment) remember(segment)
    }}
    onScroll={e => {
      const el = e.currentTarget
      if (!follow) { position.scroll = el.scrollTop; return }
      reader.track()
      const gap = el.scrollHeight - el.scrollTop - el.clientHeight
      if(el.scrollTop<previous.current && el.scrollTop<160)earlier?.()
      const down = el.scrollTop > previous.current
      previous.current = el.scrollTop
      if ((gap < 1 && position.scroll === undefined) || (down && gap <= 40)) {
        el.style.paddingBottom = ''
        anchor.current=undefined
        position.scroll = position.cursor = undefined
        show(false)
      } else pause(el)
    }}>
    <div style={{ height: total, position: 'relative' }}>
      {list.getVirtualItems().map(item => <div key={item.key} ref={list.measureElement} data-index={item.index} data-last-reply={item.index === lastReply}
        style={{ position: 'absolute', top: 0, width: '100%', transform: 'translateY(' + item.start + 'px)' }}>
        <ReadingPosition.Provider value={{id:items[item.index].key,keep:keep.current,live:lastLive.current===items[item.index].key,
          anchor:remember, away:position.scroll!==undefined}}>
        <Reveal.Provider value={reader.target === item.index}>
          <FindText.Provider value={reader.target === item.index ? reader.query ?? '' : ''}>{items[item.index].content}</FindText.Provider>
        </Reveal.Provider>
        </ReadingPosition.Provider>
      </div>)}
    </div>
  </div>
  {follow && arrivals && away && <div className="latest-anchor">
    <button onClick={latest} aria-label={latestLabel} title={latestLabel}>
      <ArrowUp size={18}/>{count > 0 && <b>{count}</b>}
    </button>
  </div>}</>
}
