import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, Plus } from '@clef/desktop-ui'
import type { Route } from '../ports'
import { canLeaveProfile } from './profile-guard'

const Expansion = createContext<{ row?: string; target?: string; route?: Route; show(row?: string, saved?: boolean): Promise<boolean> }>({ async show() {return false} })
export const useExpansion = () => useContext(Expansion)

export function SettingsRows({ target, route, children }: { target?:string; route:Route; children:ReactNode }) {
  const [selection, set] = useState<{route:Route;row?:string}>()
  const manual = selection?.route === route
  const row = manual ? selection.row : target?.split('/')[0]
  return <Expansion value={{ row, route, target:manual?undefined:target, async show(next, saved) {
    if (!saved && (next===row || !await canLeaveProfile()))return false
    set({route,row:next})
    return true
  } }}>{children}</Expansion>
}

export function useSettingTarget(id:string) {
  const {row,target,route} = useExpansion()
  const ref = useRef<HTMLDivElement>(null)
  useEffect(()=>{
    const node=ref.current
    if (row!==id||!node) return
    node.scrollIntoView({block:'nearest'})
    if (!target) return
    const field=target.split('/')[1]
    const focus=field?node.querySelector('[data-field="'+field+'"]'):node
    focus?.scrollIntoView({block:'nearest'})
    focus?.classList.add('setting-focus')
    return ()=>focus?.classList.remove('setting-focus')
  },[row,id,target,route])
  return ref
}

export function SettingRow({ id, icon, title, hint, actions, children, detail }: {
  id: string; icon?: ReactNode; title?: ReactNode; hint?: ReactNode; actions?: ReactNode; children?: ReactNode; detail?: ReactNode
}) {
  const {row, show} = useExpansion()
  const expanded = row === id
  const ref=useSettingTarget(id)
  const label=<>{icon}{typeof title==='string'?<b className="clip">{title}</b>:title}
    <small className="clip stretch" title={typeof hint==='string'?hint:undefined}>{hint}</small></>
  return <div data-setting={id} ref={ref}>
    <div className={children?'setting-line':'setting-line direct'}>
      {children?<button type="button" aria-expanded={expanded} onClick={()=>show(expanded ? undefined : id)}>
        {label}{expanded ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}
      </button>:label}
      {actions}
    </div>
    {expanded && (children||detail) && <div className="setting-well">{children||detail}</div>}
  </div>
}

export function Heading({title, add, onAdd, children}: {title: string; add?: string; onAdd?():void; children?:ReactNode}) {
  return <div className="setting-heading"><span className="stretch">{title}</span>{children}
    {add && <button type="button" className="pref-link" onClick={onAdd}><Plus size={14}/>{add}</button>}
  </div>
}

export function Cell({label, field, children}: {label:string; field?:string; children:ReactNode}) {
  return <div data-field={field}><small>{label}</small><div className="pref-row">{children}</div></div>
}

export function Foot({note,children}:{note?:ReactNode;children?:ReactNode}) {
  return <div className="setting-foot"><small className="stretch">{note}</small>{children}</div>
}
