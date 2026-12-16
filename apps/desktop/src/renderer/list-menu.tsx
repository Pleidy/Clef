import { useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronRight, SlidersHorizontal } from '@clef/desktop-ui'
import { effectiveSort, labels, modes, sorts, type ListView } from './session-list'
import { t } from './language'

export function placeMenu(menu: HTMLElement, anchor: HTMLElement, width: number, height: number) {
  const box = anchor.getBoundingClientRect()
  menu.style.left = Math.max(8, Math.min(box.right, innerWidth - width - 8)) + 'px'
  menu.style.top = Math.max(8, Math.min(box.bottom + 4, innerHeight - Math.max(height,menu.offsetHeight) - 8)) + 'px'
}

export function menuKeys(e: KeyboardEvent<HTMLElement>) {
  const button = (e.target as HTMLElement).closest('button')
  if (!button || !['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft'].includes(e.key)) return
  e.preventDefault()
  const panel = button.parentElement!
  const buttons = [...panel.querySelectorAll('button:enabled')] as HTMLButtonElement[]
  if (e.key === 'ArrowRight') panel.nextElementSibling?.querySelector<HTMLElement>('[aria-checked=true]')?.focus()
  else if (e.key === 'ArrowLeft') panel.previousElementSibling?.querySelector<HTMLElement>('[aria-expanded=true]')?.focus()
  else buttons[(buttons.indexOf(button) + buttons.length + (e.key === 'ArrowDown' ? 1 : -1)) % buttons.length]?.focus()
}

export function ListMenu({ view, change, showArchived, setShowArchived }: { showArchived: boolean; setShowArchived(value: boolean): void; view: ListView; change(patch: Partial<ListView>): void }) {
  const [sorting, setSorting] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const names = labels()
  const locked = view.mode === 'time' || view.mode === 'status'
  const sort = effectiveSort(view)
  const groupLabel = t('分组方式', 'Group by'), sortLabel = t('排序方式', 'Sort by')
  const options = sorting ? sorts : modes
  return <>
    <button className="list-trigger" popoverTarget="session-options" aria-haspopup="menu"
      aria-label={t('会话显示选项', 'Session display options')} title={t('会话显示选项', 'Session display options')}
      onClick={e => { setSorting(false); placeMenu(menu.current!, e.currentTarget, 407, 192) }}>
      <SlidersHorizontal size={15}/>
    </button>
    <div ref={menu} id="session-options" popover="auto" onKeyDown={menuKeys}
      onToggle={e => { if (e.newState === 'open') menu.current?.querySelector('button')?.focus() }}>
      <div className="list-menu" role="menu">
        {[groupLabel, sortLabel].map((label, index) => {
          const disabled = index === 1 && locked
          const select = () => { if (!disabled) setSorting(index === 1) }
          return <button role="menuitem" key={label} aria-expanded={sorting === (index === 1)} aria-haspopup="menu"
            disabled={disabled} onPointerEnter={select} onFocus={select} onClick={select}
            title={disabled ? t('此分组按最近更新排列', 'This group is sorted by last update') : undefined}>
            {label}<span>{index ? names[sort] : names[view.mode]}</span><ChevronRight size={13}/>
          </button>
        })}
        <hr/>
        <button role="menuitemcheckbox" aria-checked={showArchived} onClick={() => {
          setShowArchived(!showArchived)
          menu.current?.hidePopover()
        }}>{t('显示已归档', 'Show archived')}{showArchived && <Check size={14}/>}</button>
      </div>
      <div className="list-menu" role="menu" aria-label={sorting ? sortLabel : groupLabel} data-sort={sorting}>
        {options.map(key => {
          const selected = key === (sorting ? sort : view.mode)
          return <button role="menuitemradio" key={key} aria-checked={selected} onClick={() => {
            change({ [sorting ? 'sort' : 'mode']: key })
            menu.current?.hidePopover()
          }}>{names[key]}{selected && <Check size={14}/>}</button>
        })}
      </div>
    </div>
  </>
}
