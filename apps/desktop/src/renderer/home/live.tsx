import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight } from '@clef/desktop-ui'
import type { SessionRow } from '../../ports'
import { rowKey, status } from '../model'
import { t } from '../language'
import { HomeEmpty, type HomeData } from './parts'
import './live.css'

export default function Live({ rows, position, visible, subscriptions, render, create, navigate }: Pick<HomeData, 'navigate'> & {
  subscriptions: { current: string[] | string | null }
  rows: SessionRow[]; position: { left: number; manualUntil: number }; visible: boolean
  create(): void; render(row: SessionRow): ReactNode
}) {
  const strip = useRef<HTMLDivElement>(null)
  const [range, setRange] = useState({ first: 0, end: 0 })
  const [focus, select] = useState<string>()
  const [single, setSingle] = useState(false)
  const ids = JSON.stringify(rows.map(rowKey))
  const previous = useRef(ids)
  useLayoutEffect(() => {
    const el = strip.current
    if (!el) return
    const measure = () => {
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
  const active = JSON.stringify(visible && rows.length ? shown.map(r => r.session) : null)
  useEffect(() => {
    subscriptions.current = JSON.parse(active)
    void window.clef.showSession(subscriptions.current)
  }, [active, subscriptions])
  const running = rows.filter(row => status(row.state) === 'running').length
  return <main className="home-board">
    <div className="stage-heading home-line">
      <h1>{t('实时窗格', 'Live panes')}</h1>
      <span className="stage-status" data-ready={!rows.length}>{running}{t(' 运行中 · ', ' running · ')}{rows.length - running}{t(' 等待你', ' waiting')}</span>
      {!!rows.length && <nav className="home-line" aria-label={t('实时窗格导航', 'Live pane navigation')}>
        <div className="pane-pages home-line">
          <button disabled={!range.first} aria-label={t('上一个窗格', 'Previous pane')} onClick={() => move(range.first - 1)}><ArrowLeft size={14}/></button>
          <span>{range.first + 1}{shown.length > 1 && '–' + range.end} / {rows.length}</span>
          <button disabled={range.end >= rows.length} aria-label={t('下一个窗格', 'Next pane')} onClick={() => move(range.end)}><ArrowRight size={14}/></button>
        </div>
        <div className="home-segment">
          <button aria-pressed={!single} onClick={() => setSingle(false)}>{t('多窗格', 'Multi')}</button>
          <button aria-pressed={single} onClick={() => setSingle(true)}>{t('单窗格', 'Single')}</button>
        </div>
      </nav>}
    </div>
    {!rows.length ? <HomeEmpty live create={create} navigate={navigate}/> :
    <div className="pane-strip" ref={strip} tabIndex={0} data-single={single} onPointerDown={pause} onWheel={pause} onKeyDown={pause}>
      {rows.map((row, index) => <div className="pane-slot" key={rowKey(row)} data-current={current === row}
        onFocus={() => select(rowKey(row))} onPointerDown={() => select(rowKey(row))}>
        {visible && index >= range.first && index < range.end && render(row)}
      </div>)}
    </div>}
  </main>
}
