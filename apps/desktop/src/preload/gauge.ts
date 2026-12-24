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

function renderSections(view:PanelModel) {
  const {stats:{en},requests,more,quotas,finished,count,usage,expanded}=view
  const t=(zh:string,english:string)=>en?english:zh
  const labels= en ? ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'] : ['周日','周一','周二','周三','周四','周五','周六']
  const period=(id:string)=>id==='weekly'?t('每周','Weekly'):id==='5h'?t('5 小时','5h'):id==='pool'?t('共享','Pool'):id
  const actions=el('requests')
  while (actions.childElementCount>requests.length) actions.lastElementChild!.remove()
  for (const [i,r] of requests.entries()) {
    if (!actions.children[i]) actions.append(clone('request'))
    const item=actions.children[i] as HTMLElement
    item.onclick=()=>ipcRenderer.send('openSession',r.key)
    text(item.querySelector('b')!,'●　'+(r.approve?t('等你批准','Approval needed'):t('等你回答','Awaiting reply')))
    const wait=r.seconds<60?r.seconds+t(' 秒','s'):Math.floor(r.seconds/60)+t(' 分钟','m')
    text(item.querySelector('small')!,r.source+' · '+t('已等 ','Waiting ')+wait)
    text(item.querySelector('h3')!,r.title)
    text(item.querySelector('.question')!,r.question)
    text(item.querySelector('.line:last-child small')!,r.impact)
    text(item.querySelector('.go')!,t('去处理 ↗','Review ↗'))
    item.title=[r.title,r.question,r.impact].filter(Boolean).join('\n')
  }
  el('more').hidden=!more
  text(el('more'),t('还有 '+more+' 条',more+' more'))
  const table=el('quotas')
  const after=requests.length && !count ? el('finished') : el('more')
  if (table.previousElementSibling!==after) after.after(table)
  table.hidden=!!count || !quotas.length
  const windows=[...new Set(quotas.flatMap(q=>q.windows.map(w=>w.period)))].sort()
  if (!table.hidden) {
    table.style.setProperty('--cols',String(windows.length+1))
    const head=document.createElement('div')
    head.className='bill'
    const title=document.createElement('h3')
    text(title,t('剩余额度','Quota left'))
    head.append(title)
    for (const id of windows) {
      const label=document.createElement('small')
      text(label,period(id))
      head.append(label)
    }
    table.replaceChildren(head)
    for (const q of quotas) {
      const line=document.createElement('div')
      line.className='bill'
      const label=document.createElement('b')
      label.className='clip'
      text(label,label.title=q.name)
      line.append(label)
      for (const id of windows) {
        const w=q.windows.find(w=>w.period===id)
        if (!w) {line.append(document.createElement('div'));continue}
        const cell=clone('window')
        text(cell.querySelector('b')!,w.left+'%')
        cell.querySelector('i')!.style.width=w.left+'%'
        if (w.reset) {
          const d=new Date(w.reset)
          const when=(id==='weekly'?labels[d.getDay()]+' ':'')+d.toTimeString().slice(0,5)
          text(cell.querySelector('small')!,t(when+' 重置','Resets '+when))
        }
        line.append(cell)
      }
      table.append(line)
    }
  }
  el('bottom').hidden=!count || !quotas.length && !finished.length
  const q=quotas[0]
  const balance=count && q?q.name+t(' 剩余',' left')+q.windows.map(w=>'　'+period(w.period)+' '+w.left+'%').join(''):''
  text(el('balance'),el('balance').title=balance)
  const fold=el('fold')
  fold.hidden=!finished.length
  fold.setAttribute('aria-expanded',String(expanded))
  text(fold,t('最近完成 ','Recent ')+finished.length+(expanded?'　⌃':'　⌄'))
  const recent=el('finished')
  recent.hidden=!finished.length || !!count && !expanded
  text(recent.querySelector('h3')!,t('最近完成','Recent sessions'))
  while (recent.childElementCount>finished.length+1) recent.lastElementChild!.remove()
  for (const [i,r] of finished.entries()) {
    if (!recent.children[i+1]) recent.append(clone('event'))
    const item=recent.children[i+1] as HTMLElement
    item.onclick=()=>ipcRenderer.send('openSession',r.key)
    item.dataset.state=r.state
    item.title=[r.title,r.result].filter(Boolean).join('\n')
    text(item.querySelector('b')!,r.title)
    text(item.querySelector('em')!,r.state==='failed'?t('失败','Failed'):r.state==='stopped'?t('已停止','Stopped'):t('完成','Done'))
    text(item.querySelector('time')!,r.age)
    const result=item.querySelector('small')!
    result.hidden=!r.result
    text(result,r.result)
  }
  const dist=el('usage')
  dist.hidden=!view.distribution
  if (view.distribution && usage) {
    text(dist.querySelector('h3')!,t('今日用量','Usage today'))
    text(dist.querySelector('small')!,t('输入 + 输出　','Input + output　')+usage.total+' tokens')
    const segments=dist.querySelector('.segments')!
    const legends=el('legends')
    segments.replaceChildren()
    legends.replaceChildren()
    const colors=['var(--accent)','var(--green)','#9491c8','var(--amber)']
    for (const [i,p] of usage.providers.entries()) {
      const bar=document.createElement('i')
      bar.style.flex=String(p.share)
      bar.style.background=colors[i%colors.length]
      segments.append(bar)
      const legend=document.createElement('div')
      legend.className='legend'
      const dot=document.createElement('i')
      dot.className='dot'
      dot.style.color=bar.style.background
      const name=document.createElement('span')
      name.className='clip'
      text(name,name.title=p.name)
      legend.append(dot,name,p.share+'%')
      legends.append(legend)
    }
  }
  const week=el('week')
  week.hidden=!view.week
  if (view.week && usage) {
    text(week.querySelector('h3')!,t('近 7 天','Last 7 days'))
    const max=Math.max(...usage.days.map(d=>d.value))
    const unit=max>=1e6?1e6:max>=1000?1000:1
    text(week.querySelector('small')!,unit===1e6?t('单位　百万 tokens','Million tokens'):unit===1000?t('单位　千 tokens','Thousand tokens'):'tokens')
    el('bars').replaceChildren(...usage.days.map(({day,value},i)=>{
      const col=document.createElement('div')
      const bar=document.createElement('i')
      bar.style.height=Math.round(value*44/max)+'px'
      const number=document.createElement('small'), label=document.createElement('small')
      text(number,String(Math.round(value*10/unit)/10))
      text(label,i===6?t('今天','Today'):i===5?t('昨天','Yest.'):labels[day])
      col.append(number,bar,label)
      return col
    }))
  }
}

function bindPanel() {
  const panel=el('details')
  const list=el('sessions')
  const content=el('content')
  const pin=el('pin')
  pin.onclick=()=>ipcRenderer.send('pin')
  el('fold').onclick=()=>ipcRenderer.send('finished')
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
    const top=content.scrollTop-list.offsetTop
    const from=Math.max(0,Math.floor(top/height))
    const to=Math.max(0,Math.ceil((top+content.clientHeight)/height))
    if (from===first && to===end) return
    first=from
    end=to
    ipcRenderer.send('briefRows',first,end)
  }
  content.onscroll=briefRows
  new ResizeObserver(briefRows).observe(content)
  const resize = new ResizeObserver(entries => {
    for (const {target} of entries) if (!target.hasAttribute('data-paused')) target.scrollTop=target.scrollHeight
  })
  const rendered=new WeakMap<Element,string>()
  let trend='',sections=''
  ipcRenderer.on('panel',(_,view:PanelModel)=>{
    const {stats:s,columns,count,start,end}=view
    const t=(zh:string,en:string)=>s.en?en:zh
    document.documentElement.lang=t('zh-CN','en')
    panel.hidden=false
    pin.setAttribute('aria-label',pin.title=view.pinned?t('取消固定','Unpin panel'):t('固定面板','Pin panel'))
    pin.setAttribute('aria-pressed',String(view.pinned))
    const reveal=view.expanded && el('fold').getAttribute('aria-expanded')!=='true'
    const signature=JSON.stringify([s.en,count,view.requests,view.more,view.quotas,view.finished,view.expanded,view.usage,view.distribution,view.week])
    if (sections!==signature) {sections=signature;renderSections(view)}
    list.style.height=view.sessions+'px'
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
    meter('detailCPU',s.cpu)
    meter('detailMemory',s.memory)
    el('network').hidden=!s.traffic
    if (s.traffic) {
      text(el('rx'),s.traffic[0])
      text(el('tx'),s.traffic[1])
    }
    if (trend!==s.trend.join()) { trend=s.trend.join(); sparkline(s.trend) }
    text(el('recent'),t('近 40 秒','Last 40 s'))
    text(el('today'),t('今日','Today'))
    text(el('source'),s.remaining!==null && s.source?t('额度 · ','Quota · ')+s.source:'')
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
    if (reveal) el('finished').scrollIntoView({block:'nearest'})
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
