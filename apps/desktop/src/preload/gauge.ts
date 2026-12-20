import { ipcRenderer } from 'electron'
import type { GaugeModel } from '../main/gauge-model'

const el = (id: string) => document.getElementById(id)!
function text(node: Element, value: string) {
  if (node.textContent !== value) node.textContent = value
}

function meter(key: string, percent: number | null) {
  text(el(key), percent === null ? '—' : percent + '%')
  el(key + 'Bar').style.width = (percent ?? 0) + '%'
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

window.addEventListener('DOMContentLoaded', () => {
  const card = document.querySelector('main')!
  const toggle = () => ipcRenderer.send('toggleGauge')
  el('expand').onclick = toggle
  el('close').onclick = () => ipcRenderer.send('hideGauge')
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !el('details').hidden) toggle()
  })
  ipcRenderer.on('gauge', (_, s: GaugeModel) => {
    const t = (zh: string, en: string) => s.en ? en : zh
    document.documentElement.lang = t('zh-CN','en')
    card.querySelector<HTMLElement>('.label')!.dataset.phase = s.phase
    card.classList.toggle('glow', s.animate)
    card.style.transform = 'scale(' + s.scale + ')'
    el('close').title = t('关闭悬浮窗', 'Close gauge')
    el('expand').title = s.expanded ? t('收起详情','Hide details') : t('展开详情','Show details')
    for (const id of ['expand', 'close']) el(id).setAttribute('aria-label', el(id).title)
    el('expand').setAttribute('aria-expanded', String(s.expanded))
    text(el('status'), s.status)
    text(el('running'), t(s.running + ' 个会话', s.running + ' active'))
    text(el('rate'), s.rate)
    el('rate').style.fontSize = s.rate.length > 4 ? '23px' : s.rate.length > 3 ? '27px' : ''
    sparkline(s.trend)
    text(el('ram'), t('内存','RAM'))
    text(el('quotaName'), s.quotaLabel)
    el('quota').title = s.source
    el('quota').classList.toggle('low', s.remaining !== null && s.remaining < 10)
    meter('cpu', s.cpu)
    meter('memory', s.memory)
    meter('left', s.remaining)
    el('network').hidden = !s.traffic
    if (s.traffic) {
      text(el('rx'), s.traffic[0])
      text(el('tx'), s.traffic[1])
    }
    el('details').hidden = !s.expanded
    if (s.expanded) {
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
