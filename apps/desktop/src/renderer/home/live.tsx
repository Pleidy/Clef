import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { LiveSession } from '../tree'
import { t } from '../language'
import { HomeEmpty, type HomeData } from './parts'
import { liveCapacity, liveGrid, liveText } from './live-layout'
import './live.css'

export default function Live({ rows, position, subscriptions, render, create, navigate }: Pick<HomeData, 'navigate'> & {
  subscriptions: { current: string[] | string | null }
  rows: LiveSession[]; position: { left: number; manualUntil: number; anchor?: string }
  create(): void; render(row: LiveSession, visible: boolean): ReactNode
}) {
  const strip = useRef<HTMLDivElement>(null)
  const [size, resize] = useState({ width: 0, height: 0 })
  const [left, setLeft] = useState(position.left)
  const [focus, select] = useState(position.anchor)
  const { columns } = liveGrid(rows.length, liveCapacity(size.width, size.height).columns)
  const width = size.width / (columns || 1)
  const first = width ? Math.floor((left + .5) / width) : 0
  const end = width ? Math.ceil((left - .5) / width) + columns : 0
  const shown = rows.slice(first, end)
  const selected = shown.find(row => row.key === focus) ?? shown[0]
  const ids = JSON.stringify(rows.map(row => row.key))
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
    if (!width) return
    const el = strip.current!
    const keys: string[] = JSON.parse(ids)
    const prior = previous.current
    const old = new Set(prior)
    const added = prior ? keys.findLastIndex(key => !old.has(key)) : -1
    const anchor = position.anchor && keys.indexOf(position.anchor)
    if (added >= 0 && Date.now() >= position.manualUntil && !el.contains(document.activeElement)) {
      el.scrollLeft = (added + 1 - columns) * width
    } else if (typeof anchor === 'number' && anchor >= 0) {
      const start = Math.round(position.left / width)
      el.scrollLeft = Math.max(anchor + 1 - columns, Math.min(anchor, start)) * width
    }
    previous.current = keys
    scroll()
  }, [width, columns, ids, position])

  useLayoutEffect(() => {
    if (selected) position.anchor = selected.key
  }, [selected, position])

  function pause() { position.manualUntil = Date.now() + 10000 }
  function scroll() {
    const el = strip.current!
    if (el.clientWidth) setLeft(position.left = el.scrollLeft)
  }
  const active = JSON.stringify(size.width && shown.length ? shown.flatMap(r => r.row ? [r.id] : []) : null)
  useEffect(() => {
    if (!size.width) return
    subscriptions.current = JSON.parse(active)
    void window.clef.showSession(subscriptions.current)
  }, [active, subscriptions, !!size.width])
  return <main className="home-board" aria-label={t('实时会话', 'Live sessions')}>
    {!rows.length && <HomeEmpty live create={create} navigate={navigate}/>}
    <div className="pane-strip" ref={strip} tabIndex={rows.length ? 0 : -1} onScroll={scroll}
      data-count={columns} onPointerDown={pause} onWheel={pause} onKeyDown={pause}
      style={{ '--pane-text': liveText(columns, width) + 'px', '--columns': columns } as CSSProperties}>
      {size.width > 0 && rows.map((row, index) => {
        const visible = index >= first && index < end
        return <div className="pane-slot" key={row.key} data-current={selected === row} inert={!visible}
          onFocus={() => select(row.key)} onPointerDown={() => select(row.key)}>
          {index >= first - 1 && index <= end && render(row, visible)}
        </div>
      })}
    </div>
    {rows.length > columns && <div className="pane-position"><i style={{
      width: 100 * columns / rows.length + '%', transform: 'translateX(' + 100 * left / size.width + '%)'
    }}/></div>}
  </main>
}
