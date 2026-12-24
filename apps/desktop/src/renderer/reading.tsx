import { createContext, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, ChevronRight, ListTree, Search, X } from '@clef/desktop-ui'
import { t } from './language'
import { stepTitle } from '../ports'
import type { ListItem } from './ui'

export const Reveal = createContext(false)
export const FindText = createContext('')
export const FinalOnly = createContext(false)
export function FinalOption({ final, change }: { final: boolean; change(value: boolean): void }) {
  return <button role="menuitemcheckbox" aria-checked={final} onClick={e => {
    localStorage.finalOnly = String(!final)
    change(!final)
    e.currentTarget.closest('details')!.open = false
  }}>{final && '✓ '}{t('只看最终回复', 'Final answer only')}</button>
}

export function matches(items: ListItem[], query: string, activity?: Map<string, string[]>) {
  const hits: { key: string; occurrence: number }[] = []
  if (!query) return hits
  const needle = query.toLowerCase()
  for (const item of items) {
    let occurrence = 0
    for (const value of [...item.questions ?? [], ...item.search?.() ?? [], ...activity?.get(item.key) ?? []]) {
      const text = value.toLowerCase()
      for (let i = text.indexOf(needle); i !== -1; i = text.indexOf(needle, i + needle.length))
        hits.push({ key: item.key, occurrence: occurrence++ })
    }
  }
  return hits
}

function highlight(row: HTMLElement, query: string, occurrence: number) {
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
  const needle = query.toLowerCase()
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    if (node.parentElement?.closest('button,.chat-actions > summary')) continue
    const text = node.data.toLowerCase()
    for (let i = text.indexOf(needle); i !== -1; i = text.indexOf(needle, i + needle.length)) {
      if (occurrence-- > 0) continue
      for (const parent of row.querySelectorAll('details'))
        if (parent.contains(node)) parent.open = true
      const range = new Range()
      range.setStart(node, i)
      range.setEnd(node, i + needle.length)
      CSS.highlights.set('chat-match', new Highlight(range))
      return range.getBoundingClientRect()
    }
  }
}

export function useReading(items: ListItem[], container: RefObject<HTMLDivElement | null>, enabled: boolean,
  jump: (index: number) => void, restore: (offset?: number) => void, load?: () => void) {
  const [query, search] = useState<string>()
  const [index, choose] = useState(0)
  const [question, select] = useState<{ key: string; slot: number }>()
  const [current, mark] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const returning = useRef(0)
  useLayoutEffect(() => () => cancelAnimationFrame(returning.current), [])
  const original = useRef<{ key: string; distance: number }>(undefined)
  const menu = useRef<HTMLDetailsElement>(null)
  const questions = useMemo(() => items.flatMap(item => item.questions?.map((text, slot) => ({ text, key: item.key, slot })) ?? []), [items])
  const [activity, update] = useState(new Map<string, string[]>())
  const turns = query && items.some(item => item.activity) ? JSON.stringify(items.filter(item => item.activity).map(item => item.key)) : ''
  useLayoutEffect(() => {
    if (!turns) return
    const entries = new Map<string, string[]>()
    const ids: string[] = JSON.parse(turns)
    let stops: (() => void)[] = []
    let frame = 0
    function batch() {
      stops.forEach(stop => stop())
      const group = ids.splice(0, 8)
      let pending = group.length
      stops = group.map(id => window.clef.turnActivity(id, false, ({ steps }) => {
        entries.set(id, steps.flatMap(step => [stepTitle(step, t), step.command !== step.title ? step.command ?? '' : '', step.output ?? '']))
        if (--pending === 0) frame = requestAnimationFrame(() => {
          update(new Map(entries))
          batch()
        })
      }))
    }
    batch()
    return () => { cancelAnimationFrame(frame); stops.forEach(stop => stop()); update(new Map()) }
  }, [turns])
  const hits = useMemo(() => matches(items, query ?? '', activity), [items, query, activity])
  const at = hits.length ? index % hits.length : 0
  const hit = hits[at]
  const key = query == null ? question?.key : hit?.key
  const target = items.findIndex(item => item.key === key)
  function visible() {
    const el = container.current!
    const top = el.getBoundingClientRect().top
    const rows = [...el.querySelectorAll<HTMLElement>(':scope > div > [data-index]')]
    const first = rows.find(r => r.getBoundingClientRect().bottom > top && !items[Number(r.dataset.index)].key.startsWith('history/'))
    if (!first) return
    return { key: items[Number(first.dataset.index)].key, distance: first.getBoundingClientRect().top - top }
  }
  function track() {
    if (!menu.current?.open) return
    const el = container.current!
    const top = el.getBoundingClientRect().top
    const prompts = [...el.querySelectorAll<HTMLElement>('.turn-input')]
    const prompt = prompts.findLast(p => p.getBoundingClientRect().top <= top + 36) ?? prompts[0]
    if (!prompt) return
    const row = prompt.closest<HTMLElement>('[data-index]')!
    mark(items[Number(row.dataset.index)].key + '/' + [...row.querySelectorAll('.turn-input')].indexOf(prompt))
  }
  function close() {
    search(undefined)
    const saved = original.current
    if (!saved) { restore(); return }
    const i = items.findIndex(item => item.key === saved.key)
    jump(i)
    returning.current = requestAnimationFrame(() => {
      const el = container.current!
      const row = el.querySelector<HTMLElement>('[data-index="' + i + '"]')
      if (row) restore(el.scrollTop + row.getBoundingClientRect().top - el.getBoundingClientRect().top - saved.distance)
    })
  }
  useLayoutEffect(() => {
    if (!enabled) return
    function shortcut(e: KeyboardEvent) {
      if (e.isComposing || document.querySelector('dialog:modal')) return
      if (e.key === 'Escape' && query != null) {
        e.preventDefault()
        e.stopPropagation()
        close()
      } else if (e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        if (query != null) { input.current?.select(); return }
        const el = container.current!
        original.current = el.scrollHeight - el.clientHeight - el.scrollTop <= 1 ? undefined : visible()
        if (menu.current) menu.current.open = false
        select(undefined)
        search('')
        choose(0)
        load?.()
      }
    }
    window.addEventListener('keydown', shortcut, true)
    return () => window.removeEventListener('keydown', shortcut, true)
  })
  useLayoutEffect(() => {
    if (target < 0) return
    jump(target)
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const el = container.current!
        const row = el.querySelector<HTMLElement>('[data-index="' + target + '"]')
        if (!row) return
        const box = hit && query ? highlight(row, query, hit.occurrence) :
          row.querySelectorAll('.turn-input')[question!.slot]?.getBoundingClientRect()
        if (box) restore(el.scrollTop + box.top - el.getBoundingClientRect().top - (hit ? el.clientHeight / 3 : 16))
      })
    })
    return () => { cancelAnimationFrame(frame); CSS.highlights.delete('chat-match') }
  }, [target, query, at, question, hit?.occurrence])
  useLayoutEffect(() => {
    menu.current?.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' })
  }, [current])
  const actions = enabled && document.getElementById('chat-actions')
  function next(step: number) { choose((at + step + hits.length) % hits.length) }
  const controls = <>
    {actions && questions.length >= 3 && createPortal(<details ref={menu} className="question-index" onKeyDown={e => {
      if (e.key === 'Escape') { e.currentTarget.open = false; e.currentTarget.querySelector('summary')!.focus() }
    }} onToggle={e => {
      if (e.currentTarget.open) { load?.(); track() }
    }}>
      <summary aria-label={t('问题目录','Questions')} title={t('问题目录','Questions')}><ListTree size={17}/></summary>
      <div className="shell-pop">{questions.map((q, i) => <button key={q.key+'/'+q.slot} aria-current={current === q.key+'/'+q.slot}
        title={q.text} onClick={() => { search(undefined); select(q); menu.current!.open = false }}>
        <small>{i+1}</small><span className="clip">{q.text}</span></button>)}</div>
    </details>, actions)}
    {query != null && <div className="find-bar flex">
      <Search size={15}/><input ref={input} autoFocus value={query} aria-label={t('对话内查找','Find in conversation')}
        placeholder={t('对话内查找','Find in conversation')} onChange={e => { search(e.target.value); choose(0) }}
        onKeyDown={e => { if (!e.nativeEvent.isComposing && e.key === 'Enter' && hits.length) next(e.shiftKey ? -1 : 1) }}/>
      <small role="status">{hits.length ? at + 1 : 0} / {hits.length}</small>
      <button disabled={!hits.length} aria-label={t('上一个','Previous')} onClick={() => next(-1)}><ChevronRight size={15} style={{transform:'rotate(-90deg)'}}/></button>
      <button disabled={!hits.length} aria-label={t('下一个','Next')} onClick={() => next(1)}><ChevronDown size={15}/></button>
      <button aria-label={t('关闭查找','Close find')} onClick={close}><X size={15}/></button>
    </div>}
  </>
  return { controls, target, track, query }
}
