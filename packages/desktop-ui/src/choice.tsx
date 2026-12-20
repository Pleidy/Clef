import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Zap, RotateCcw, RefreshCw, Check, ChevronDown, Hand, ShieldAlert, SquareTerminal, Box, Search } from 'lucide-react'
import { labels } from './ui.tsx'
import './choice.css'

export type Option = { group?: string; id: string; label: string; suffix?: ReactNode; detail?: string; disabled?: boolean; icon?: ReactNode; warning?: boolean }
type Props = { label: string; value: string; choices: Option[]; change(id: string): void; title?: string
  search?: boolean; custom?: boolean; permission?: boolean; children?: ReactNode; disabled?: boolean; reason?: string }

export function Choice({ label, value, choices, change, title, search, custom, permission, children, disabled, reason }: Props) {
  const id = useId(), t = labels(undefined)
  const trigger = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null)
  const [filter, setFilter] = useState('')
  const [input, setInput] = useState(false)
  const [more, setMore] = useState(false)
  const [confirming, confirm] = useState<Option>()
  const active = choices.find(v => v.id === value)
  const matches = choices.filter(o => [o.label, o.group ?? '', o.id].some(s => s.toLowerCase().includes(filter.trim().toLowerCase())))
  useEffect(() => {
    const el = menu.current!
    function position() {
      if (!el.matches(':popover-open') || !trigger.current) return
      const rect = trigger.current.getBoundingClientRect()
      const up = rect.top - 18, down = innerHeight - rect.bottom - 18
      const above = down < el.scrollHeight && up > down
      el.style.maxHeight = Math.max(96, above ? up : down) + 'px'
      el.style.left = Math.max(8, Math.min(innerWidth - el.offsetWidth - 8, rect.left)) + 'px'
      el.style.top = (above ? rect.top - el.offsetHeight - 8 : rect.bottom + 8) + 'px'
    }
    function toggle() {
      if (el.matches(':popover-open')) {
        position()
        el.querySelector<HTMLElement>('input, [aria-checked=true]:enabled, button[role=menuitemradio]:enabled')?.focus({ preventScroll: true })
      } else { setFilter(''); setInput(false); setMore(false); confirm(undefined) }
    }
    const observer = new ResizeObserver(position)
    observer.observe(el)
    el.addEventListener('toggle', toggle)
    window.addEventListener('resize', position)
    document.addEventListener('scroll', position, true)
    return () => {
      observer.disconnect()
      el.removeEventListener('toggle', toggle)
      window.removeEventListener('resize', position)
      document.removeEventListener('scroll', position, true)
    }
  }, [])
  function apply(v: string) {
    menu.current?.hidePopover()
    trigger.current?.focus({ preventScroll: true })
    change(v)
  }
  function choose(o: Option) {
    const levels = ['plan', 'read-only', 'ask', 'assisted', 'full-access']
    if (permission && levels.indexOf(o.id) > levels.indexOf(value)) confirm(o)
    else apply(o.id)
  }
  return <>
    <button type="button" className={'cf-choice' + (active?.warning ? ' cf-risk' : '')} ref={trigger}
      disabled={disabled} title={reason ?? label} aria-haspopup="menu" aria-label={label} popoverTarget={id}>
      {children ?? <><span>{active?.label ?? (value || label)}</span><ChevronDown size={14}/></>}
    </button>
    <div role="menu" aria-label={label} className={'cf-options' + (permission ? ' permissions' : '')}
      id={id} ref={menu} popover="auto" onKeyDown={e => {
        e.stopPropagation()
        if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key) || input || confirming) return
        const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]:enabled'))
        if (!items.length) return
        if (e.key === 'Enter') {
          if (e.target instanceof HTMLInputElement) { e.preventDefault(); items[0].click() }
          return
        }
        e.preventDefault()
        const index = items.indexOf(document.activeElement as HTMLButtonElement)
        items.at(index < 0 ? (e.key === 'ArrowDown' ? 0 : -1) : (index + (e.key === 'ArrowDown' ? 1 : -1)) % items.length)?.focus()
      }}>
      {confirming ? <div className="choice-note">
        <b>{t('确认提高权限？', 'Increase permissions?')}</b>
        <p>{confirming.label} · {confirming.detail}</p>
        <button type="button" onClick={() => confirm(undefined)}>{t('取消', 'Cancel')}</button>
        <button type="button" onClick={() => apply(confirming.id)}>{t('确认切换', 'Confirm')}</button>
      </div> : input ? <div className="choice-note">
        <input autoFocus aria-label={t('模型 ID', 'Model ID')} placeholder="Model ID" value={filter} onChange={e => setFilter(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (filter.trim()) apply(filter.trim()) } }}/>
        <button type="button" onClick={() => setInput(false)}>{t('返回', 'Back')}</button>
        <button type="button" disabled={!filter.trim()} onClick={() => apply(filter.trim())}>{t('使用此模型', 'Use model')}</button>
      </div> : <>
      {title && <div className="choice-heading">{title}{permission && <button type="button" onClick={() => setMore(!more)}>{t('了解更多', 'Learn more')}</button>}</div>}
      {more && <p className="choice-note">{t('子会话不能突破父级限制，派发与合并须单独授权。', 'Child sessions inherit restrictions. Delegation and merging require separate authorization.')}</p>}
      {search && <div className="choice-search"><Search size={15}/><input type="search" aria-label={t('搜索模型', 'Search models')}
        placeholder={t('搜索模型', 'Search models')} value={filter} onChange={e => setFilter(e.target.value)}/></div>}
       {matches.map((o,i) => <Fragment key={o.id}>
        {o.group && matches[i-1]?.group !== o.group && <div className="choice-heading">{o.group}</div>}
        <button role="menuitemradio" aria-checked={value === o.id} type="button"
        className={o.warning ? 'cf-risk' : undefined} disabled={o.disabled} onClick={() => choose(o)}>
        {o.icon}<span>{o.label}{o.detail && <small>{o.detail}</small>}</span>{o.suffix}{o.id === value && <Check size={16}/>}
      </button></Fragment>)}
      {custom && <button type="button" onClick={() => { setInput(true); setFilter('') }}>{t('自定义模型', 'Custom model')}</button>}
      </>}
    </div>
  </>
}

export function ModelChoice({ values, value, change, custom = false, score }: { score?(model:string):ReactNode; values: string[]; value?: string; change(id: string): void; custom?: boolean }) {
  const t = labels(undefined)
  return <Choice label={t('模型','Model')} value={value ?? ''} search custom={custom} change={change}
    choices={[{ id: '', label: t('跟随默认','Default') }, ...Array.from(new Set(values.filter(Boolean)), id => ({ id, label: displayModel(id), suffix:score?.(id), icon: <Box size={16}/> }))]}/>
}
export function EffortChoice({ values, value, change }: { values: string[]; value?: string; change(id: string): void }) {
  const t = labels(undefined)
  if (!values.length) return null
  return <Choice label={t('思考强度','Reasoning effort')} title={t('思考强度','Reasoning effort')} value={value ?? ''} change={change}
    choices={values.filter(Boolean).map(id => ({ id, label: id }))}/>
}
export function AccessChoice({ values, value, change, locked }: { locked?: boolean; values: string[]; value?: string; change(mode: string): void }) {
  const t = labels(undefined)
  const choices = [
    { id: 'ask', icon: <Hand/>, label: t('请求批准','Request approval'), detail: t('将执行端的审批请求交给你','Send approval requests to you') },
    { id: 'assisted', icon: <SquareTerminal/>, label: t('帮我批准','Assist approvals'), detail: t('只自动批准明确允许的低风险操作','Only approve verified low-risk actions') },
    { id: 'full-access', warning: true, icon: <ShieldAlert/>, label: t('完全访问权限','Full access'), detail: t('可访问互联网和本机文件','Can access the internet and local files') },
  ].map(o => !locked && values.includes(o.id) ? o :
    { ...o, disabled: true, detail: locked ? o.detail : t('当前执行端不支持此审批方式','Unavailable on this provider') })
  return <Choice permission title={locked ? t('当前会话暂时无法更改权限。','Permissions cannot be changed right now.') : t('如何批准 Clef 的操作？','Approve Clef actions')} label={t('权限','Permissions')} value={value ?? ''} choices={choices} change={change}>
    {value === 'full-access' ? t('完全访问','Full access') : choices.find(o => o.id === value)?.label ?? (value ? t('受限 · ', 'Restricted · ') + (value === 'plan' ? t('仅规划','Planning only') : t('仅可查看','View only')) : t('跟随默认','Default'))}
  </Choice>
}


export function displayModel(id: string) {
  return id.replace(/^gpt-([0-9.]+)-([a-z])/, (_, version, letter) => 'GPT-' + version + ' ' + letter.toUpperCase())
}

export function ModelPanel({ evidence, catalog, options, models, efforts, model, effort, fast, toggle, change, reset }: {
  evidence?: { score(model:string,effort?:string):ReactNode; card(model?:string,effort?:string):ReactNode }
  catalog?: { loading: boolean; failed: boolean; builtin?: boolean; refresh(): void }
  options?: { id:string; model:string; group:string }[]
  models: string[]; efforts: string[]; model?: string; effort?: string; fast?: boolean; toggle?: () => void
  change(field: 'model' | 'effort', value: string): void; reset(): void
}) {
  const t = labels(undefined), id = useId()
  const levels = [...new Set(efforts.filter(Boolean))]
  const index = Math.max(0, levels.indexOf(effort || ''))
  const last = levels.length - 1
  const value = effort || t('选择强度','Choose effort')
  const selected = options?.find(o => o.id === model)
  const [side,place]=useState('')
  useEffect(()=>{
    const root=document.getElementById(id)
    if(!root||!evidence)return
    const fit=()=>{
      if(!root.matches(':popover-open'))return place('')
      const rect=root.getBoundingClientRect()
      place(innerWidth-rect.right>280?'right':rect.left>280?'left':'inside')
    }
    fit()
    root.addEventListener('toggle',fit)
    window.addEventListener('resize',fit)
    return ()=>{root.removeEventListener('toggle',fit);window.removeEventListener('resize',fit)}
  },[id,!!evidence])
  if (options && !catalog && !levels.length && !toggle) return <Choice label={t('模型','Model')} search value={model ?? ''}
    change={v => change('model',v)} choices={options.map(o=>({id:o.id,label:o.model,group:o.group,suffix:evidence?.score(o.model,effort)}))}>
    <span>{selected ? displayModel(selected.model) : t('选择模型','Select model')}</span>
    {selected && options.some(o=>o.model===selected.model && o.id!==selected.id) && <small>{selected.group}</small>}
    <ChevronDown size={12}/>
  </Choice>
  return <>
    <button type="button" className="model-trigger" aria-label={t('模型与思考强度','Model and effort')} popoverTarget={id}>
      <span>{displayModel(selected?.model ?? (model || t('默认模型','Default model')))}</span>
      {selected && options?.some(o => o.model === selected.model && o.id !== selected.id) && <small>{selected.group}</small>}
      {/* The popover is centered on this button. Reserve the widest level even before the first drag. */}
      {(effort || levels.length > 1) && <small className="effort-label">
        <span>{effort}</span>
        {levels.map(level => <span key={level} aria-hidden="true" data-level={level}/>)}
      </small>}
      {catalog?.loading && !levels.length && <small>{t('加载中…','Loading…')}</small>}
      {catalog?.failed && <small>{t('刷新失败','Refresh failed')}</small>}
    </button>
    <div id={id} popover="auto" className="model-panel" data-side={side} onKeyDown={e => e.stopPropagation()}>
      <div>{toggle && <button type="button" aria-label={t('快速模式','Fast mode')} aria-pressed={!!fast} onClick={toggle}><Zap size={16}/></button>}
        <strong>{levels.length ? value : t('模型','Model')}</strong>
        <button type="button" title={t('恢复默认','Reset')} aria-label={t('恢复默认','Reset')} onClick={reset}><RotateCcw size={16}/></button>
      </div>
      {options ? <Choice label={t('模型','Model')} search value={model ?? ''} change={v => change('model',v)}
        choices={options.map(o => ({ id:o.id, label:o.model, group:o.group, suffix:evidence?.score(o.model,effort) }))}/> :
        <ModelChoice score={name=>evidence?.score(name,effort)} values={models} value={model} change={v => change('model',v)}/>}
      {levels.length > 1 && <label className="effort-track">
        <span style={{ width: 'calc(15px + (100% - 30px) * ' + index / Math.max(1, last) + ')' }}/>
        <i>{levels.map(level => <b key={level}/>)}</i>
        <input type="range" min={0} max={last} step={1} value={index}
          aria-label={t('思考强度','Reasoning effort')} aria-valuetext={value}
          onChange={e => change('effort',levels[Number(e.target.value)])}/>
      </label>}
      {levels.length > 1 && <div className="effort-levels">
        {levels.map(level => <button type="button" key={level} aria-pressed={level === effort}
          onClick={() => change('effort', level)}>{level}</button>)}
      </div>}
      {side&&evidence?.card(selected?.model??model,effort)}
      {catalog && <div className="catalog-action" role="status">
        {catalog.loading ? t('正在读取模型目录…','Refreshing models…') : catalog.failed
          ? t('模型目录刷新失败','Could not refresh models') : catalog.builtin ? t('内置，未经执行端确认','Built-in, unverified') : null}
        <button type="button" disabled={catalog.loading} onClick={catalog.refresh}
          aria-label={t('刷新模型目录','Refresh models')} title={t('刷新模型目录','Refresh models')}>
          <RefreshCw size={13}/>{catalog.failed && t('重试','Retry')}
        </button>
      </div>}
    </div>
  </>
}
