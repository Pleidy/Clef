import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Alert } from 'react-native'
import { expect, it, vi } from 'vitest'
import { ComposerCard } from '../src/ComposerCard'
import { useDictation } from '../src/useDictation'

const taps = new Map()
vi.mock('../modules/clef-remote', () => ({ nativeRemote: vi.fn() }))
vi.mock('react-native', () => {
  const block = ({ children }) => createElement('div', null, children)
  return {
    Animated: { Value: class {}, View: block }, TextInput: () => null, Text: block, View: block,
    Alert: { alert: vi.fn() }, DynamicColorIOS: ({ light }) => light,
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
  }
})
vi.mock('../src/useDictation', () => ({ useDictation: vi.fn() }))
vi.mock('../src/Motion', () => ({ useEffects: () => ({ motion: false }) }))
vi.mock('../src/client', () => ({}))
vi.mock('../src/Decide', () => ({}))
vi.mock('../src/Questions', () => ({}))
vi.mock('../src/Sheet', () => ({}))
vi.mock('../src/Acknowledgement', () => ({}))
vi.mock('../src/Outgoing', () => ({}))
vi.mock('../src/Queue', () => ({ queueEntries: () => [] }))
vi.mock('../src/ui', () => ({
  s: {}, Glass: ({ children }) => createElement('section',null,children), Icon: () => null, Fade: () => null,
  Tap: ({ accessibilityLabel, onPress, disabled }) => {
    if (!disabled) taps.set(accessibilityLabel,onPress)
    return createElement('button',null,accessibilityLabel)
  },
}))

it.each([false,true])('keeps progress out of the dock and stop inside the composer (dictation %s)', voice => {
  taps.clear()
  const session = { session:'task', state:'running', startedAt:Date.now() }
  const client = { online:true, canDecide:true, summary:{decisions:[]}, local:{catalog:{routes:[]}},
    receiptsFor:()=>[], stopping:()=>false, lastSend:0, stop:vi.fn() }
  useDictation.mockReturnValue(voice ? {state:{phase:'listening',text:'检查'},preview:{before:'检查',after:''}} : {})
  const html = renderToStaticMarkup(createElement(ComposerCard, {
    client, session, id:'task', field:{value:voice?'':'检查'}, disabled:voice, children:'gpt-5.4',
  }))
  expect(html).not.toContain('正在处理')
  expect(html).toContain('<section>')
  if (!voice) expect(html.split('</section>')[1]).toMatch(/gpt-5\.4.*将排队/)
  expect(html.indexOf('停止当前任务')).toBeGreaterThan(html.indexOf('<section>'))
  expect([...taps.keys()].slice(-2)).toEqual(['停止当前任务',voice?'完成听写':'将排队'])
  taps.get('停止当前任务')()
  expect(client.stop).not.toHaveBeenCalled()
  Alert.alert.mock.lastCall[2][1].onPress()
  expect(client.stop).toHaveBeenCalledWith(session)
})
