import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { nativeRemote } from '../modules/clef-remote'
import { insertSpeech, listen, useDictation } from '../src/useDictation'
import { DictationBar } from '../src/DictationBar'
import { ComposerCard } from '../src/ComposerCard'

vi.mock('../modules/clef-remote', () => ({ nativeRemote: vi.fn() }))
vi.mock('react-native', () => {
  const block = ({ children }) => createElement('div', null, children)
  return {
    Animated: { Value: class {}, View: block }, TextInput: () => null,
    Text: block, View: block, ActivityIndicator: () => null, Keyboard: { dismiss: vi.fn() },
    Alert: { alert: vi.fn() }, DynamicColorIOS: ({ light }) => light,
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
  }
})
vi.mock('../src/Motion', () => ({ useEffects: () => ({ motion: false }) }))
vi.mock('../src/ComposerStatus', () => ({ ComposerStatus: ({ stop }) => stop ?? null }))
vi.mock('../src/ui', () => ({
  s: {}, Glass: ({ children }) => children, Icon: () => null, Fade: () => null,
  Tap: ({ children, accessibilityLabel }) => createElement('button', { 'aria-label': accessibilityLabel }, children),
}))

function microphone() {
  let listener
  const remove = vi.fn()
  const bridge = {
    addListener(name, fn) {
      expect(name).toBe('chatSpeech')
      listener = fn
      return { remove }
    },
    startChatDictation: vi.fn().mockResolvedValue(true),
    endChatDictation: vi.fn().mockResolvedValue(undefined),
  }
  nativeRemote.mockReturnValue(bridge)
  return { bridge, remove, emit(phase, text, id = bridge.startChatDictation.mock.lastCall[0]) {
    listener({ id, phase, text })
  } }
}

it('inserts at the selection in UTF-16, preserving the suffix and limiting only new text', () => {
  expect(insertSpeech('好', undefined, '的')).toEqual({ before: '好的', after: '', truncated: false })
  const range = { start: 2, end: 4 }
  expect(insertSpeech('📁文件夹', range, '目录')).toEqual({ before: '📁目录', after: '夹', truncated: false })
  expect(insertSpeech('📁文件夹', range, '')).toMatchObject({ before: '📁', after: '文件夹' })
  expect(insertSpeech('AB', { start: 1, end: 1 }, '好😀', 4)).toEqual({ before: 'A好', after: 'B', truncated: true })
})

it('waits for the final correction, ignores other recordings and commits once', () => {
  const { bridge, remove, emit } = microphone()
  const show = vi.fn(), commit = vi.fn()
  const recording = listen(bridge, show, commit)
  recording.finish()
  expect(bridge.endChatDictation).not.toHaveBeenCalled()
  emit('listening')
  emit('partial', '检查带码')
  emit('done', '另一段', 'stale')
  expect(show.mock.lastCall[0].text).toBe('检查带码')
  recording.finish()
  recording.finish()
  expect(bridge.endChatDictation).toHaveBeenCalledTimes(1)
  expect(bridge.endChatDictation).toHaveBeenCalledWith(bridge.startChatDictation.mock.lastCall[0], true)
  expect(commit).not.toHaveBeenCalled()
  emit('done', '检查代码。')
  emit('done', '重复回调')
  expect(commit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: '检查代码。' }))
  expect(remove).toHaveBeenCalledTimes(1)
})

function composer(readOnly = false) {
  const mic = microphone()
  const client = { local: { drafts: { task: { text: '请优化界面' } } },
    device: { access: readOnly ? 'readOnly' : 'control' }, send: vi.fn() }
  const onChangeText = vi.fn()
  let voice
  function Hook() {
    voice = useDictation(client, 'task', { value: '请优化界面', onChangeText })
    return null
  }
  renderToStaticMarkup(createElement(Hook))
  voice.select({ start: 1, end: 3 })
  voice.start()
  return { ...mic, client, voice, onChangeText }
}

it('previews without draft writes and keeps recognized text on interruption without sending', () => {
  const { client, emit, onChangeText } = composer()
  emit('listening')
  emit('partial', '检查')
  expect(onChangeText).not.toHaveBeenCalled()
  emit('interrupted')
  expect(onChangeText).toHaveBeenCalledExactlyOnceWith('请检查界面')
  expect(client.send).not.toHaveBeenCalled()
})

it.each(['cancel', 'changed draft', 'changed computer', 'changed session', 'read only'])('discards late text after %s', reason => {
  const { client, voice, emit, onChangeText, remove, bridge } = composer()
  emit('listening')
  emit('partial', '检查')
  if (reason === 'cancel') {
    voice.finish()
    voice.cancel()
    expect(bridge.endChatDictation).toHaveBeenLastCalledWith(expect.any(String), false)
  }
  if (reason === 'changed draft') client.local.drafts.task.text = '新草稿'
  if (reason === 'changed computer') client.local = { drafts: {} }
  if (reason === 'changed session') client.selected = 'other-session'
  if (reason === 'read only') client.device.access = 'readOnly'
  emit('done', '检查')
  expect(onChangeText).not.toHaveBeenCalled()
  expect(remove).toHaveBeenCalledTimes(1)
})

it('does not write to the draft on permission denial and allows retry', () => {
  const { emit, voice, bridge, onChangeText } = composer()
  emit('microphone')
  expect(onChangeText).not.toHaveBeenCalled()
  voice.start()
  expect(bridge.startChatDictation).toHaveBeenCalledTimes(2)
  emit('listening')
  emit('done', '检查')
  expect(onChangeText).toHaveBeenCalledExactlyOnceWith('请检查界面')
})

it('removes listeners if startup fails or the composer leaves during a permission prompt', async () => {
  const { bridge, remove, emit } = microphone()
  const complete = vi.fn()
  bridge.startChatDictation.mockRejectedValueOnce(new Error('unavailable'))
  listen(bridge, vi.fn(), complete)
  await Promise.resolve()
  expect(complete).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ phase: 'failed' }))
  const recording = listen(bridge, vi.fn(), complete)
  recording.cancel()
  emit('listening')
  emit('done', 'hello')
  expect(complete).toHaveBeenCalledTimes(1)
  expect(remove).toHaveBeenCalledTimes(2)
})

it('keeps the microphone out of read-only chats and shows only cancel and confirm during dictation', () => {
  const { bridge } = composer(true)
  expect(bridge.startChatDictation).not.toHaveBeenCalled()
  const render = access => renderToStaticMarkup(createElement(ComposerCard, {
    client: { device: { access }, local: {} }, id: 'chat', field: { value: '' }, disabled: true,
  }))
  expect(render('readOnly')).not.toContain('语音输入')
  expect(render('control')).toContain('语音输入')
  const bar = renderToStaticMarkup(createElement(DictationBar, {
    state: { id: '1', phase: 'listening', started: 1, text: '检查' },
    preview: { before: '请检查', after: '界面' },
  }))
  expect(bar).toContain('取消听写')
  expect(bar).toContain('完成听写')
  expect(bar).toContain('请检查')
  expect(bar).not.toContain('发送消息')
})

it('finishes a held recording on release even while the microphone is starting and never sends it',()=>{
  const {voice,bridge,emit,onChangeText,client}=composer()
  voice.release()
  emit('listening')
  expect(bridge.endChatDictation).toHaveBeenCalledExactlyOnceWith(expect.any(String),true)
  emit('done','确认')
  expect(onChangeText).toHaveBeenCalledWith('请确认界面')
  expect(client.send).not.toHaveBeenCalled()
})
