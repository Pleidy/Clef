import { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, PanelRight } from '@clef/desktop-ui'
import type { SessionRow } from '../../ports'
import { rowKey, type Overview } from '../model'
import { Icon } from '../ui'
import { t } from '../language'
import type { HomeData } from './parts'
import './live.css'

const HomePanel = lazy(() => import('../home-panel'))

export default function Live({ rows, model, position, visible, subscriptions, render, right, title, ...home }: HomeData & {
  subscriptions: { current: string[] | string | null }
  rows: SessionRow[]; model: Overview; position: { left: number; manualUntil: number }; visible: boolean
  right: boolean; title: string; render(row: SessionRow): ReactNode
}) {
  const strip = useRef<HTMLDivElement>(null)
  const [range, setRange] = useState({ first: 0, end: 0 })
  const [focus, select] = useState<string>()
  const [single, setSingle] = useState(false)
  const ids = JSON.stringify(rows.map(rowKey))
  const previous = useRef(ids)
  useLayoutEffect(() => {
    const el = strip.current!
    function measure() {
      const width = el.firstElementChild!.getBoundingClientRect().width
      position.left = el.scrollLeft
      const first = Math.max(0, Math.floor((el.scrollLeft + 0.5) / width))
      const end = Math.min(el.children.length, Math.ceil((el.scrollLeft + el.clientWidth - 0.5) / width))
      setRange(old => old.first === first && old.end === end ? old : { first, end })
    }
    el.scrollLeft = position.left
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    el.addEventListener('scroll', measure)
    return () => { observer.disconnect(); el.removeEventListener('scroll', measure) }
  }, [position, ids, single])
  useLayoutEffect(() => {
    const prior = new Set<string>(JSON.parse(previous.current))
    const keys: string[] = JSON.parse(ids)
    const added = keys.findLastIndex(key => !prior.has(key))
    previous.current = ids
    if (added >= 0 && Date.now() >= position.manualUntil) {
      strip.current!.children[added].scrollIntoView({ inline: 'nearest', block: 'nearest' })
    }
  }, [ids, position])
  function pause() { position.manualUntil = Date.now() + 10000 }
  function move(index: number) {
    pause()
    select(rowKey(rows[index]))
    strip.current!.children[index].scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }
  const shown = rows.slice(range.first, range.end)
  const current = shown.find(r => rowKey(r) === focus) ?? shown[0]
  const active = JSON.stringify(visible ? shown.map(r => r.session) : null)
  useEffect(() => {
    subscriptions.current = JSON.parse(active)
    void window.clef.showSession(subscriptions.current)
  }, [active, subscriptions])
  return <>
    <main className="home-board">
      <div className="home-title">
        <h1 className="clip">{title}</h1>
        <nav aria-label={t('实时窗格导航', 'Live pane navigation')}>
          <button disabled={!range.first} aria-label={t('上一个窗格', 'Previous pane')} onClick={() => move(range.first - 1)}><Icon name="left" size={14}/></button>
          <span>{range.first + 1}{shown.length > 1 && ' – ' + range.end} / {rows.length}</span>
          <button disabled={range.end >= rows.length} aria-label={t('下一个窗格', 'Next pane')} onClick={() => move(range.end)}><ChevronRight size={14}/></button>
          <i className="home-divider"/>
          <label>
            {shown.length > 1 ? <PanelRight size={16}/> : <span className="pane-square"/>}<ChevronDown size={13}/>
            <select value={single ? 'one' : 'auto'} aria-label={t('窗格布局', 'Pane layout')} onChange={e => setSingle(e.target.value === 'one')}>
              <option value="auto">{t('自动排列', 'Automatic')}</option><option value="one">{t('单窗格', 'Single pane')}</option>
            </select>
          </label>
        </nav>
      </div>
      <div className="pane-strip" ref={strip} tabIndex={0} data-single={single} onPointerDown={pause} onWheel={pause} onKeyDown={pause}>
        {rows.map((row, index) => <div className="pane-slot" key={rowKey(row)} data-current={current === row}
          onFocus={() => select(rowKey(row))} onPointerDown={() => select(rowKey(row))}>
          {visible && index >= range.first && index < range.end && render(row)}
        </div>)}
      </div>
    </main>
    {right && <Suspense><HomePanel {...home} live={{ shown, current, rows, move, agents: model.agents }}/></Suspense>}
  </>
}
