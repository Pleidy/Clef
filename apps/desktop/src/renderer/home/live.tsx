import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight } from '@clef/desktop-ui'
import type { SessionRow } from '../../ports'
import { rowKey } from '../model'
import { t } from '../language'
import { HomeEmpty, type HomeData } from './parts'
import { liveCapacity, liveGrid, liveText } from './live-layout'
import './live.css'

export default function Live({ rows, position, subscriptions, render, create, navigate }: Pick<HomeData, 'navigate'> & {
  subscriptions: { current: string[] | string | null }
  rows: SessionRow[]; position: { left: number; manualUntil: number; anchor?: string }
  create(): void; render(row: SessionRow, onCurrentPage: boolean): ReactNode
}) {
  const strip = useRef<HTMLDivElement>(null)
  const [size, resize] = useState({ width: 0, height: 0 })
  const [page, setPage] = useState(0)
  const [packing, pack] = useState({ capacity: 0, shift: 0 })
  const [focus, select] = useState(position.anchor)
  const [neighbor, preview] = useState<number>()
  const { columns, capacity } = liveCapacity(size.width, size.height)
  const count = Math.ceil(rows.length / capacity)
  // Repack before committing the new grid. Keep the anchored page's React
  // key even when its index changes, so the focused editor stays in the DOM.
  if (size.width && packing.capacity !== capacity) {
    const start = page * packing.capacity
    const slot = rows.slice(start, start + packing.capacity).findIndex(row => rowKey(row) === focus)
    const anchor = packing.capacity ? start + Math.max(slot, 0) : rows.findIndex(row => rowKey(row) === focus)
    const next = anchor >= 0 ? Math.floor(anchor / capacity) : Math.round(position.left / size.width)
    const target = Math.max(0, Math.min(next, count - 1))
    pack({ capacity, shift: packing.shift + page - target })
    setPage(target)
    preview(undefined)
  }
  const current = Math.max(0, Math.min(page, count - 1))
  const first = current * capacity
  const shown = rows.slice(first, first + capacity)
  const selected = shown.find(row => rowKey(row) === focus) ?? shown[0]
  const ids = JSON.stringify(rows.map(rowKey))
  const previous = useRef<string[]>(undefined)

  useLayoutEffect(() => {
    const el = strip.current!
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = el
      // A hidden window can briefly have no layout. Keep its last usable grid.
      if (width && height) resize({ width, height })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    if (!size.width || !count) return
    const el = strip.current!
    const keys: string[] = JSON.parse(ids)
    const prior = previous.current
    let next = page
    if (prior) {
      const anchor = focus && prior.slice(first, first + capacity).includes(focus) ? focus : prior[first]
      const index = keys.indexOf(anchor)
      if (index >= 0) next = Math.floor(index / capacity)
      const old = new Set(prior)
      const added = keys.findLastIndex(key => !old.has(key))
      if (added >= 0 && Date.now() >= position.manualUntil && !el.contains(document.activeElement)) {
        next = Math.floor(added / capacity)
      }
    }
    previous.current = keys
    const target = Math.max(0, Math.min(next, count - 1))
    position.left = el.scrollLeft = target * size.width
    setPage(target)
    preview(undefined)
  }, [size.width, capacity, ids, position, count])

  useLayoutEffect(() => {
    if (size.width && selected) position.anchor = rowKey(selected)
  }, [size.width, selected, position])

  function pause() { position.manualUntil = Date.now() + 10000 }
  function move(next: number) {
    pause()
    strip.current!.scrollLeft = next * size.width
  }
  function scroll() {
    const el = strip.current!
    if (!el.clientWidth) return
    const offset = el.scrollLeft / el.clientWidth
    const next = Math.max(0, Math.min(Math.round(offset), count - 1))
    position.left = el.scrollLeft
    setPage(next)
    // Keep both sides of a swipe painted, but subscribe only to the nearest page.
    preview(Math.abs(offset - next) < 0.001 ? undefined : offset > next ? next + 1 : next - 1)
  }
  // macOS reports a covered window as hidden. Only paging or leaving this view
  // should release the live streams and their incremental activity readers.
  const active = JSON.stringify(size.width && shown.length ? shown.map(r => r.session) : null)
  useEffect(() => {
    if (!size.width) return
    subscriptions.current = JSON.parse(active)
    void window.clef.showSession(subscriptions.current)
  }, [active, subscriptions, !!size.width])
  const pager = document.getElementById('live-pages')
  return <main className="home-board" aria-label={t('实时会话', 'Live sessions')}>
    {pager && count > 1 && createPortal(<nav className="pane-pages home-line" aria-label={t('实时会话翻页', 'Live session pages')}>
      <button disabled={!current} aria-label={t('上一页', 'Previous page')} onClick={() => move(current - 1)}><ChevronLeft size={14}/></button>
      <span>{first + 1}{shown.length > 1 && '–' + (first + shown.length)} / {rows.length}</span>
      <button disabled={current + 1 >= count} aria-label={t('下一页', 'Next page')} onClick={() => move(current + 1)}><ChevronRight size={14}/></button>
    </nav>, pager)}
    {!rows.length && <HomeEmpty live create={create} navigate={navigate}/>}
    <div className="pane-strip" ref={strip} tabIndex={rows.length ? 0 : -1} onScroll={scroll}
      onPointerDown={pause} onWheel={pause} onKeyDown={pause}>
      {size.width > 0 && Array.from({ length: count }, (_, index) => {
        const start = index * capacity
        const entries = rows.slice(start, start + capacity)
        const grid = liveGrid(entries.length, columns)
        return <div className="pane-page" data-count={grid.columns} key={index + packing.shift} inert={index !== current}
          style={{ gridTemplateColumns: 'repeat(' + grid.columns + ', minmax(0,1fr))', gridTemplateRows: 'repeat(' + grid.rows + ', minmax(0,1fr))' }}>
          {(current === index || neighbor === index) && entries.map((row, slot) =>
            <div className="pane-slot" key={rowKey(row)} data-current={selected === row}
              style={{ '--pane-text': liveText(grid.columns, (size.width - grid.columns + 1) / grid.columns * (slot < grid.tall ? grid.span : 1)) + 'px',
                ...(slot < grid.tall && { gridRow: 'span 2', gridColumn: 'span ' + grid.span }) } as CSSProperties}
              onFocus={() => select(rowKey(row))} onPointerDown={() => select(rowKey(row))}>
              {render(row, current === index)}
            </div>)}
        </div>
      })}
    </div>
  </main>
}
