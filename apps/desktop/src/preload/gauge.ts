import { ipcRenderer } from 'electron'
import type { GaugeModel } from '../main/gauge-model'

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

function sessions(s: GaugeModel) {
  const list = el('sessions')
  const template = el('session') as HTMLTemplateElement
  list.style.height = s.listHeight + 'px'
  while (list.children.length > s.agents.length) list.lastElementChild!.remove()
  for (const [i, a] of s.agents.entries()) {
    if (!list.children[i]) list.appendChild(template.content.cloneNode(true))
    const row = list.children[i] as HTMLElement
    row.dataset.phase = a.phase
    row.title = [a.name, a.model, a.status, a.rate === '—' ? '' : a.rate + ' tok/s'].filter(Boolean).join(' · ')
    text(row.querySelector('.clip')!, a.name)
    text(row.querySelector('small')!, a.model)
    text(row.querySelector('.phase')!, a.status)
    text(row.querySelector('b')!, a.rate)
  }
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
  const card = document.querySelector('main')!
  const scale = makeScale()
  const toggle = () => ipcRenderer.send('toggleGauge')
  const dial = el('dial')
  bindDial(dial, toggle)
  el('close').onclick = () => ipcRenderer.send('hideGauge')
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !el('details').hidden) toggle()
  })
  ipcRenderer.on('gauge', (_, s: GaugeModel, anchor?: { above: boolean; alignRight: boolean }) => {
    const t = (zh: string, en: string) => s.en ? en : zh
    document.documentElement.lang = t('zh-CN','en')
    const label = card.querySelector<HTMLElement>('.label')!
    label.dataset.phase = s.alarm?'waiting':s.phase
    label.classList.toggle('many', s.running >= 10)
    card.classList.toggle('glow', s.animate)
    card.classList.toggle('above', !!anchor?.above)
    card.classList.toggle('right', !!anchor?.alignRight)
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
    el('network').hidden = !s.traffic
    el('traffic').hidden = !s.traffic || s.minimal
    if (s.traffic) {
      const short = (rate: string) => rate.replace(/ (K|M)?B\/s$/, '$1').replace(/\.0([KM])$/, '$1')
      text(el('down'), short(s.traffic[0]))
      text(el('up'), short(s.traffic[1]))
      el('traffic').title = '↓ ' + s.traffic[0] + '   ↑ ' + s.traffic[1]
      text(el('rx'), s.traffic[0])
      text(el('tx'), s.traffic[1])
    }
    el('details').hidden = !s.expanded
    if (s.expanded) {
      el('system').hidden = !s.minimal
      if (s.minimal) {
        text(el('detailRAM'), t('内存','RAM'))
        text(el('detailQuota'), s.quotaLabel)
        meter('detailCPU', s.cpu)
        meter('detailMemory', s.memory)
        meter('detailLeft', s.remaining)
      }
      sparkline(s.trend)
      text(el('recent'), t('近 40 秒','Last 40 s'))
      text(el('today'), t('今日','Today'))
      text(el('source'), s.source ? t('额度 · ','Quota · ') + s.source : '')
      text(el('inputLabel'), t('输入','Input'))
      text(el('outputLabel'), t('输出','Output'))
      text(el('peakLabel'), t('峰值 / 秒','Peak / s'))
      text(el('input'), s.input)
      text(el('output'), s.output)
      text(el('peak'), s.peak)
    }
    sessions(s)
    card.hidden = false
  })
})
