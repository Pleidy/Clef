import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Alert } from 'react-native'
import { expect, it, vi } from 'vitest'
import { ComposerCard } from '../src/ComposerCard'
import { useDictation } from '../src/useDictation'

const taps = new Map()
vi.mock('../modules/clef-remote', () => ({ nativeRemote: vi.fn() }))
vi.mock('react-native', () => {
  const block = ({ children, style }) => createElement('div',
    {'data-height':Array.isArray(style)?Object.assign({},...style).height:style?.height},children)
  return {
    Animated: { Value: class {}, View: block }, ScrollView: block, TextInput: () => createElement('input'), Text: block, View: block,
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

it('fixes only the empty field at 40pt and lets multiline messages grow',()=>{
  useDictation.mockReturnValue({})
  const render=value=>renderToStaticMarkup(createElement(ComposerCard,{
    client:{},direct:true,id:'chat',field:{value},disabled:true,
  }))
  expect(render('')).toContain('data-height="40"><input')
  expect(render('一行\n二行')).not.toContain('data-height="40"><input')
})

it.each([false,true])('keeps progress out of the dock and stop inside the composer (dictation %s)', voice => {
  taps.clear()
  const session = { session:'task', state:'running', startedAt:Date.now() }
  const client = { online:true, canDecide:true, summary:{decisions:[]}, local:{catalog:{}},
    receiptsFor:()=>[], stopping:()=>false, lastSend:0, stop:vi.fn() }
  useDictation.mockReturnValue(voice ? {state:{phase:'listening',text:'检查'},preview:{before:'检查',after:''}} : {})
  const html = renderToStaticMarkup(createElement(ComposerCard, {
    client, session, id:'task', field:{value:voice?'':'检查'}, disabled:voice, children:'gpt-5.4',
  }))
  expect(html).not.toContain('正在处理')
  expect(html).toMatch(/连接新版电脑端.*gpt-5\.4.*停止当前任务/)
  if (!voice) expect(html).toMatch(/停止当前任务.*将排队/)
  expect([...taps.keys()].slice(-2)).toEqual(['停止当前任务',voice?'完成听写':'将排队'])
  taps.get('停止当前任务')()
  expect(client.stop).not.toHaveBeenCalled()
  Alert.alert.mock.lastCall[2][1].onPress()
  expect(client.stop).toHaveBeenCalledWith(session)
})

it('places child sessions before add and confirms stop on the external continuation',()=>{
  taps.clear()
  useDictation.mockReturnValue({})
  const session={session:'continuation',state:'running',continuation:true}
  const client={online:true,canDecide:true,summary:{decisions:[]},local:{catalog:{}},
    receiptsFor:()=>[],stopping:()=>false,lastSend:0,stop:vi.fn()}
  const html=renderToStaticMarkup(createElement(ComposerCard,{
    client,session,external:true,id:'external/original',field:{value:'',editable:false},disabled:true,
    children:'Claude Code',childrenButton:'子会话',
  }))
  expect(html).toMatch(/Claude Code.*子会话.*添加内容.*停止当前任务/)
  taps.get('停止当前任务')()
  expect(client.stop).not.toHaveBeenCalled()
  Alert.alert.mock.lastCall[2][1].onPress()
  expect(client.stop).toHaveBeenCalledWith(session)
})
