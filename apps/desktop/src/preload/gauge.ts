import { ipcRenderer } from 'electron'
import type { Card, GaugeModel, PanelModel } from '../main/gauge-model'

const el = (id: string) => document.getElementById(id)!
function text(node: Element, value: string) {
  if (node.textContent !== value) node.textContent = value
}

function meter(key: string, percent: number | null) {
  text(el(key), percent === null ? '—' : percent + '%')
}

// Stop the speed scale above the left and right readouts.
function makeScale() {
  const ticks = el('ticks')
  const limit = 65
  const angle = (fraction: number) => limit * (2 * fraction - 1)
  const radians = limit * Math.PI / 180
  const dx = 65 * Math.sin(radians), y = 72 - 65 * Math.cos(radians)
  el('track').setAttribute('d', `M${72 - dx} ${y} A65 65 0 0 1 ${72 + dx} ${y}`)
  const count = 31
  for (let i = 0; i < count; i++) {
    const tick = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
    const major = i % 5 === 0
    const fraction = i / (count - 1)
    tick.setAttribute('x', major ? '70.7' : '70.9')
    tick.setAttribute('y', '10.5')
    tick.setAttribute('width', major ? '2.6' : '2.2')
    tick.setAttribute('height', major ? '7' : '4.7')
    tick.setAttribute('rx', '1.1')
    tick.setAttribute('transform', 'rotate(' + angle(fraction) + ' 72 72)')
    tick.classList.toggle('major', major)
    tick.style.setProperty('--pos', fraction * 100 + '%')
    ticks.append(tick)
  }
  const arc = document.querySelector<SVGUseElement>('#arc')!
  const bead = document.querySelector<SVGCircleElement>('#bead')!
  let lit = 0
  return (sweep: number) => {
    const next = sweep > 0 ? 1 + Math.floor(sweep * (count - 1)) : 0
    while (lit < next) ticks.children[lit++].classList.add('on')
    while (lit > next) ticks.children[--lit].classList.remove('on')
    arc.style.opacity = bead.style.opacity = sweep > 0 ? '1' : '0'
    arc.style.strokeDashoffset = String(100 * (1 - sweep))
    bead.style.transform = 'rotate(' + angle(sweep) + 'deg)'
  }
}

function sparkline(values: number[]) {
  const peak = Math.max(10, ...values)
  const points = Array.from({length: 40}, (_, i) => ({
    x: 2 + i * 94 / 39, y: 29 - 24 * (values[i + values.length - 40] || 0) / peak,
  }))
  // Interpolate each pair without overshooting an observed peak or a zero.
  let path = 'M2 ' + points[0].y
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], mid = (a.x + b.x) / 2
    path += 'C' + mid + ' ' + a.y + ' ' + mid + ' ' + b.y + ' ' + b.x + ' ' + b.y
  }
  el('line').setAttribute('d', path)
  el('fill').setAttribute('d', path + 'V34H2Z')
  el('tip').setAttribute('cy', String(points[39].y))
  el('chart').style.opacity = values.some(v => v > 0) ? '1' : '.4'
}

function clone(id:string) {
  return (el(id) as HTMLTemplateElement).content.firstElementChild!.cloneNode(true) as HTMLElement
}

function renderCard(row:HTMLElement, a:Card, detail:boolean) {
  const find=(selector:string)=>row.querySelector<HTMLElement>(selector)!
  const body=find('.body')
  row.dataset.phase=a.phase
  row.dataset.key=String(a.key)
  if (a.open) {
    row.setAttribute('role','button')
    row.tabIndex=0
    row.onclick=()=>ipcRenderer.send('openSession',a.key)
    row.onkeydown=e=>{
      if (detail && (e.key==='ArrowDown' || e.key==='ArrowUp')) {
        e.preventDefault()
        body.scrollTop+=e.key==='ArrowDown'?48:-48
      }
      if (e.key==='Enter'||e.key===' ') { e.preventDefault(); row.click() }
    }
  } else {
    row.removeAttribute('role')
    row.removeAttribute('tabindex')
    row.onclick=row.onkeydown=null
  }
  const meta=detail ? a.source : [a.source,a.model].filter(Boolean).join('   ·   ')
  for (const [selector,value] of [['.title',a.title],['.meta span',meta],['.short',a.progress],['footer span',a.model]]) {
    const node=find(selector)
    text(node,value)
    node.title=value
  }
  text(find('.phase span'),a.status)
  if (!detail) return
  text(find('.user span'),a.user)
  text(find('.earlier'),a.earlier)
  text(find('.answer'),a.answer)
  const steps=find('.steps')
  while (steps.childElementCount>a.steps.length) steps.lastElementChild!.remove()
  for (const [i,s] of a.steps.entries()) {
    if (!steps.children[i]) steps.append(clone('step'))
    const step=steps.children[i]
    text(step.querySelector('span')!,s.title)
    step.setAttribute('title',s.title)
    const mark=step.querySelector('b')!
    text(mark,s.approved ? document.documentElement.lang==='en'?'Approved':'已批准' : s.status==='failed'?'×':s.status==='running'?'…':s.status==='stopped'?'–':'✓')
    mark.classList.toggle('error',s.status==='failed')
    const path=step.querySelector('path')!
    const icon=s.command ?
      'M3 5h18v14H3z M6 9l3 3-3 3m5 0h5':'M5 2h9l5 5v15H5z M14 2v6h5 M8 12h8m-8 4h8'
    if (path.getAttribute('d')!==icon) path.setAttribute('d',icon)
  }
  const heading=['waiting','completed','failed','stopped'].includes(a.phase)?a.status:a.progress
  text(find('.note b'),heading)
  text(find('.note div'),a.note===heading?'':a.note)
  if (!body.hasAttribute('data-paused')) body.scrollTop=body.scrollHeight
}

function bindPanel() {
  const panel=el('details')
  const list=el('sessions')
  const prev=el('prev') as HTMLButtonElement, next=el('next') as HTMLButtonElement
  prev.onclick=()=>ipcRenderer.send('page',false)
  next.onclick=()=>ipcRenderer.send('page',true)
  el('brief').onclick=()=>ipcRenderer.send('mode',false)
  el('detail').onclick=()=>ipcRenderer.send('mode',true)
  panel.onmouseleave=()=>ipcRenderer.send('leave')
  let first=0,end=0
  function briefRows() {
    const height=list.firstElementChild?.clientHeight
    if (!height || panel.classList.contains('detailed')) return
    const from=Math.floor(list.scrollTop/height)
    const to=Math.ceil((list.scrollTop+list.clientHeight)/height)
    if (from===first && to===end) return
    first=from
    end=to
    ipcRenderer.send('briefRows',first,end)
  }
  list.onscroll=briefRows
  new ResizeObserver(briefRows).observe(list)
  const resize = new ResizeObserver(entries => {
    for (const {target} of entries) if (!target.hasAttribute('data-paused')) target.scrollTop=target.scrollHeight
  })
  const rendered=new WeakMap<Element,string>()
  let trend=''
  ipcRenderer.on('panel',(_,view:PanelModel)=>{
    const {stats:s,columns,count,start,end}=view
    const t=(zh:string,en:string)=>s.en?en:zh
    document.documentElement.lang=t('zh-CN','en')
    panel.hidden=false
    panel.classList.toggle('detailed',!!columns)
    panel.classList.toggle('wide',columns>1)
    el('modes').hidden=!count
    el('brief').setAttribute('aria-pressed',String(!columns))
    el('detail').setAttribute('aria-pressed',String(!!columns))
    text(el('brief'),t('简要','Brief'))
    text(el('detail'),t('详细','Detail'))
    el('pages').hidden=!columns || count<=columns
    text(el('range'),(start+1)+'–'+end+' / '+count)
    prev.disabled=!start
    next.disabled=end===count
    prev.setAttribute('aria-label',t('上一页','Previous page'))
    next.setAttribute('aria-label',t('下一页','Next page'))
    text(el('detailRAM'),t('内存','RAM'))
    text(el('detailQuota'),s.quotaLabel)
    meter('detailCPU',s.cpu)
    meter('detailMemory',s.memory)
    meter('detailLeft',s.remaining)
    el('network').hidden=!s.traffic
    if (s.traffic) {
      text(el('rx'),s.traffic[0])
      text(el('tx'),s.traffic[1])
    }
    if (trend!==s.trend.join()) { trend=s.trend.join(); sparkline(s.trend) }
    text(el('recent'),t('近 40 秒','Last 40 s'))
    text(el('today'),t('今日','Today'))
    text(el('source'),s.source?t('额度 · ','Quota · ')+s.source:'')
    el('source').title=s.source
    text(el('inputLabel'),t('输入','Input'))
    text(el('outputLabel'),t('输出','Output'))
    text(el('peakLabel'),t('峰值 / 秒','Peak / s'))
    text(el('input'),s.input)
    text(el('output'),s.output)
    text(el('peak'),s.peak)
    const keys=new Set(view.cards.map(a=>String(a.key)))
    for (const node of list.querySelectorAll('article')) if (!keys.has(node.dataset.key!)) {
      resize.unobserve(node.querySelector('.body')!)
      node.remove()
    }
    for (const [i,a] of view.cards.entries()) {
      const existing=list.querySelector<HTMLElement>('[data-key="'+a.key+'"]')
      const row=existing ?? clone('session')
      if (row!==list.children[i]) list.insertBefore(row,list.children[i] ?? null)
      const {rate,elapsed,...content}=a
      text(row.querySelector(columns?'footer strong':'.meta span:nth-child(2)')!,rate)
      text(row.querySelector(columns?'footer span:last-child':'.meta span:last-child')!,elapsed)
      const key=columns+JSON.stringify(content)
      if (rendered.get(row)===key) continue
      renderCard(row,a,!!columns)
      if (!existing) {
        const body=row.querySelector<HTMLElement>('.body')!
        let previous=body.scrollTop
        body.onscroll=()=>{
          if (body.scrollHeight-body.clientHeight-body.scrollTop<4) body.removeAttribute('data-paused')
          else if (body.scrollTop<previous) body.setAttribute('data-paused','')
          previous=body.scrollTop
        }
        resize.observe(body)
      }
      rendered.set(row,key)
    }
    if (!columns) briefRows()
  })
}

// Native draggable regions swallow clicks. Capture the pointer instead, with
// a little tolerance for hand movement and a separate keyboard click path.
function bindDial(dial: HTMLElement, toggle: () => void) {
  let start: PointerEvent | undefined
  let moved = false
  dial.onpointerdown = e => {
    if (e.button !== 0 || !e.isPrimary) return
    start = e
    moved = false
    dial.setPointerCapture(e.pointerId)
  }
  dial.onpointermove = e => {
    if (!start || start.pointerId !== e.pointerId) return
    if (!moved) {
      if (Math.hypot(e.screenX - start.screenX, e.screenY - start.screenY) < 4) return
      moved = true
      dial.classList.add('moving')
    }
    ipcRenderer.send('moveGauge', Math.round(e.screenX - start.clientX), Math.round(e.screenY - start.clientY))
  }
  dial.onlostpointercapture = () => {
    start = undefined
    dial.classList.remove('moving')
  }
  dial.onclick = e => { if (!moved || e.detail === 0) toggle() }
}

window.addEventListener('DOMContentLoaded', () => {
  let pass=false
  window.addEventListener('mousemove',e=>{
    const outside=!(e.target as Element).closest('#details,#dial,#close')
    if (outside!==pass && !e.buttons) ipcRenderer.send('passThrough',pass=outside)
  })
  window.addEventListener('keydown',e=>{
    if (e.key==='Escape') ipcRenderer.send('collapse')
  })
  if (location.hash==='#panel') return bindPanel()
  const card = document.querySelector('main')!
  const scale = makeScale()
  const toggle = () => ipcRenderer.send('toggleGauge')
  const dial = el('dial')
  bindDial(dial, toggle)
  el('close').onclick = () => ipcRenderer.send('hideGauge')
  ipcRenderer.on('gauge', (_, s: GaugeModel) => {
    const t = (zh: string, en: string) => s.en ? en : zh
    document.documentElement.lang = t('zh-CN','en')
    const label = card.querySelector<HTMLElement>('.label')!
    label.dataset.phase = s.alarm?'waiting':s.phase
    label.classList.toggle('many', s.running >= 10)
    card.classList.toggle('glow', s.animate)
    card.classList.toggle('with-traffic', !!s.traffic && !s.minimal)
    card.classList.toggle('minimal', s.minimal)
    card.classList.toggle('tiny', s.diameter < 88)
    card.style.setProperty('--diameter', s.diameter + 'px')
    card.style.setProperty('--scale', String(s.scale))
    el('close').title = t('关闭悬浮窗', 'Close gauge')
    el('close').setAttribute('aria-label', el('close').title)
    dial.setAttribute('aria-label', s.expanded ? t('收起详情','Hide details') : t('展开详情','Show details'))
    dial.setAttribute('aria-expanded', String(s.expanded))
    text(el('status'), s.dialStatus)
    el('status').title = s.status
    dial.title = (s.alarm?t('模型监测异常 · ','Model alert · '):'') + s.status + (s.running ? ' · ' + s.running + t(' 个会话',' active') : '')
    el('running').hidden = s.running === 0
    el('running').title = t(s.running + ' 个会话', s.running + ' active')
    text(el('count'), s.running > 99 ? '99+' : String(s.running))
    text(el('rate'), s.rate)
    el('rate').style.fontSize = s.rate.length > 4 ? '19px' : s.rate.length > 3 ? '24px' : ''
    scale(s.sweep)
    text(el('ram'), t('内存','RAM'))
    text(el('quotaName'), s.dialQuota)
    el('quota').title = [s.source, s.quotaLabel].filter(Boolean).join(' · ')
    el('quota').classList.toggle('low', s.remaining !== null && s.remaining < 10)
    meter('cpu', s.cpu)
    meter('memory', s.memory)
    meter('left', s.remaining)
    el('traffic').hidden = !s.traffic || s.minimal
    if (s.traffic) {
      const short = (rate: string) => rate.replace(/ (K|M)?B\/s$/, '$1').replace(/\.0([KM])$/, '$1')
      text(el('down'), short(s.traffic[0]))
      text(el('up'), short(s.traffic[1]))
      el('traffic').title = '↓ ' + s.traffic[0] + '   ↑ ' + s.traffic[1]
    }
    card.hidden = false
  })
})
