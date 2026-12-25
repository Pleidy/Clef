import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight } from '@clef/desktop-ui'
import type { Checklist } from '@clef/provider-admin/turns'
import { checklistRange, currentStep } from '../ports'
import { t } from './language'
import './checklist.css'

export function ChecklistRows({steps,still=false,start=0,end=steps.length}: Pick<Checklist,'steps'> & {
  still?:boolean; start?:number; end?:number
}) {
  return steps.slice(start,end).map(({title,status},i)=>{
    const running=status==='in_progress' && !still
    const done=status==='done'
    const skipped=status==='skipped' || status==='failed'
    const label=running ? t('进行中','In progress') : done ? t('已完成','Completed') :
      skipped ? t('已跳过','Skipped') : t('未开始','Pending')
    return <div className="check-step" key={start+i} data-active={running}>
      <svg role="img" aria-label={label} width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeLinecap="round">
        {done || skipped ? <>
          <circle cx="8" cy="8" r="6.75" fill="currentColor" stroke="none" opacity=".8"/>
          <path d={done?'M4.8 8.1 7.1 10.4 11.4 5.9':'M5 8h6'} stroke="var(--clef-surface)" strokeLinejoin="round" strokeWidth="1.7"/>
        </> : running ? <>
          <circle cx="8" cy="8" r="6" strokeWidth="1.65" opacity=".2"/>
          <path d="M2 8a6 6 0 0 1 10.24-4.24" strokeWidth="1.65"/>
        </> : <circle cx="8" cy="8" r="6" strokeWidth="1.25" strokeDasharray="1.6 3.1124"/>}
      </svg>
      <span>{title}</span>
    </div>
  })
}

export function ChecklistCard({plan,still,full,onVisible}: {
  plan:Checklist; still?:boolean; full?:boolean; onVisible?(visible:boolean):void
}) {
  const [expanded,expand]=useState(false)
  const ref=useRef<HTMLElement>(null)
  useLayoutEffect(()=>{
    if (!onVisible) return
    const card=ref.current!
    const observer=new IntersectionObserver(([entry])=>onVisible(entry.intersectionRect.height>0),{root:card.closest('.timeline')})
    observer.observe(card)
    return ()=>{ observer.disconnect(); onVisible(false) }
  },[onVisible])
  const {steps,intro}=plan
  const current=currentStep(plan)
  const next=current<0 ? steps.findIndex(s=>s.status==='pending') : current
  const [start,end]=full || expanded ? [0,steps.length] : checklistRange(steps.length,next<0 ? steps.length-1 : next)
  function more(n:number,above:boolean) {
    return n>0 && <button className="more-steps" onClick={()=>expand(true)}>
      {t((above?'上方':'下方')+'还有 '+n+' 步',n+' more '+(n===1?'step':'steps')+(above?' above':' below'))}<ChevronRight size={14}/>
    </button>
  }
  return <section className="checklist" ref={ref} aria-label={t('任务清单','Checklist')}>
    {intro && <div className="check-intro">{intro}</div>}
    {more(start,true)}
    <ChecklistRows {...{steps,start,end,still}}/>
    {more(steps.length-end,false)}
    {expanded && steps.length>8 && <button className="more-steps" onClick={()=>expand(false)}>{t('收起','Collapse')}<ChevronDown size={14}/></button>}
  </section>
}
