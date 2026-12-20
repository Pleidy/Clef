import { expect, it } from 'vitest'
import { gaugeBounds, gaugeModel, gaugeSize } from '../src/main/gauge-model'
import { defaults, mergeSettings } from '../src/main/source-defaults'
import { quotaKey } from '../src/metric-sources'
import type { MetricSnapshot } from '../src/ports'

function sample() {
  const settings = defaults('/test')
  const quota = { routeId:'agy', family:'Gemini', window:'5h', usedPercent:99.6264, stale:false }
  settings.pin = quotaKey(quota)
  return {
    settings, quotas:[quota], cpu:37, memory:81, running:1, trend:Array(44).fill(37),
    today:{input:1327000,output:12300}, peak:145, rate:0,
    agents:[{title:'private topic',provider:'codex',phase:'tool',model:'GPT',rate:0},
      {title:'other session',provider:'',phase:'waiting',rate:0}],
  } as MetricSnapshot
}

it('shows the pinned window, system load and silent sessions without exposing session titles in the compact view', () => {
  const s = sample()
  const view = gaugeModel(s, false, false)
  expect(view).toMatchObject({rate:'0', status:'等待确认', running:2, cpu:37, memory:81, remaining:0.4,
    source:'Antigravity · Gemini',quotaLabel:'5h 剩余', agents:[], traffic:null})
  expect(JSON.stringify(view)).not.toContain('private topic')
  expect(view.trend).toHaveLength(40)
  s.quotas[0].stale = true
  expect(gaugeModel(s, true, true).remaining).toBeNull()
  s.quotas = []
  expect(gaugeModel(s, false, false)).toMatchObject({remaining:null, quotaLabel:'5h 剩余'})
})

it('abbreviates the dial period while keeping the full remaining quota label for details', () => {
  const s = sample()
  expect(gaugeModel(s, false, false)).toMatchObject({dialQuota:'5h', remaining:0.4})
  s.quotas[0].window = 'weekly'
  s.quotas[0].usedPercent = 32
  s.settings.pin = quotaKey(s.quotas[0])
  expect(gaugeModel(s, false, false)).toMatchObject({dialQuota:'7d', remaining:68, quotaLabel:'周剩余'})
  expect(gaugeModel(s, true, true)).toMatchObject({dialQuota:'7d', remaining:68, quotaLabel:'7d left'})
  s.quotas = []
  expect(gaugeModel(s, false, false)).toMatchObject({dialQuota:'7d', remaining:null})
})

it('keeps all sessions scrollable, handles disabled glow and uses only the existing network sample', () => {
  const s = sample()
  s.agents.push(...s.agents)
  s.settings.animate = false
  s.settings.network = true
  s.networkReady = true
  s.traffic = [{name:'Codex',rx:1024,tx:56}]
  const detail = gaugeModel(s, true, true)
  expect(detail).toMatchObject({input:'1.3M', output:'12.3K', peak:'145', animate:false, traffic:['1.0 KB/s','56 B/s']})
  expect(detail.agents).toHaveLength(4)
  expect(detail.agents[0]).toMatchObject({status:'Using tools', model:'GPT', rate:'—'})
  s.agents.pop()
  expect(gaugeSize(gaugeModel(s, true, true))).toEqual(gaugeSize(detail))
  expect(detail.height).toBeGreaterThan(gaugeModel(s, true, false).height)
})

it('migrates old size presets, restores exact diameters and rejects corrupt preferences', () => {
  for (const [value, expected] of [
    ['small',127], ['medium',144], ['large',173], [undefined,144], ['unknown',144],
    [NaN,144], [Infinity,144], [42,64], [450,200], [95.6,96], [83,83],
  ] as const) {
    expect(mergeSettings('/test', {gaugeSize:value}).gaugeSize).toBe(expected)
  }
})

it('keeps a resized gauge on the same display', () => {
  const s = sample()
  const screen = {x:-1440,y:25,width:1440,height:850}
  const initial = gaugeBounds(screen, gaugeSize(gaugeModel(s, true, false)))
  s.settings = mergeSettings('/test', {gaugeSize:'large'})
  const large = gaugeBounds(screen, gaugeSize(gaugeModel(s, true, true)), initial)
  expect(large.width).toBeGreaterThan(initial.width)
  expect(large.x+large.width).toBe(initial.x+initial.width)
  expect(large.y+large.height).toBe(initial.y+initial.height)
  s.settings = mergeSettings('/test', {gaugeSize:'small'})
  const small = gaugeSize(gaugeModel(s, false, false))
  expect(small.width).toBeLessThan(initial.width)
  expect(gaugeBounds(screen, small, {...initial,x:-2000,y:-100})).toMatchObject({x:-1440,y:25})
})

it('keeps the dial round at all sizes with or without traffic and leaves headroom for high speeds', () => {
  const s = sample()
  for (let size=64;size<=200;size++) {
    s.settings.gaugeSize = size
    s.settings.network = false
    const frame = gaugeSize(gaugeModel(s, false, false))
    expect(frame).toEqual({width:size+24,height:size+24})
    s.settings.network = true
    expect(gaugeSize(gaugeModel(s, false, false))).toEqual(frame)
  }
  const sweep = (rate: number) => gaugeModel({...s, rate}, false, false).sweep
  expect(sweep(0)).toBe(0)
  expect(sweep(100)).toBe(0.5)
  expect(sweep(500)).toBeGreaterThan(sweep(100))
  expect(sweep(500)).toBeLessThan(1)
})

it('keeps the detail panel readable and moves vitals there for small diameters', () => {
  const s = sample()
  s.settings.gaugeSize=64
  const tiny = gaugeModel(s, false, true)
  s.settings.gaugeSize=116
  const normal = gaugeModel(s, false, true)
  expect(tiny.minimal).toBe(true)
  expect(normal.minimal).toBe(false)
  expect(tiny.width).toBe(normal.width)
  expect(tiny.height-tiny.diameter).toBe(normal.height-normal.diameter+36)
})

it('keeps the dial anchored when the expanded panel crosses the display midpoint', () => {
  const s = sample()
  const area = {x:0, y:0, width:1440, height:900}
  const compact = gaugeSize(gaugeModel(s, false, false))
  const detail = gaugeSize(gaugeModel(s, false, true))
  for (const [x, y, right, above] of [[660,380,true,true], [620,350,false,false]] as const) {
    const before = {x, y, ...compact}
    const expanded = gaugeBounds(area, detail, before)
    expect(expanded).toMatchObject({alignRight:right, above})
    expect(expanded.x + (right ? detail.width - compact.width : 0)).toBe(x)
    expect(expanded.y + (above ? detail.height - compact.height : 0)).toBe(y)
    expect(gaugeBounds(area, compact, expanded, expanded)).toMatchObject(before)
  }
})
