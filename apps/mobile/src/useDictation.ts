import { haptic } from './haptic'
import { useLayoutEffect, useRef, useState } from 'react'
import { Alert, Keyboard, Linking, type TextInputProps } from 'react-native'
import { nativeRemote, type ChatSpeech } from '../modules/clef-remote'
import type { Client } from './client'

type Range = { start: number, end: number }
type Listening = {
  id: string
  phase: 'preparing' | 'listening' | 'finishing'
  started?: number
  text: string
}

// Native selections and JS strings both use UTF-16 offsets. Keep the unselected
// suffix even when the external chat's character limit is reached.
export function insertSpeech(value: string, range: Range | undefined, spoken: string, limit?: number) {
  const start = Math.min(value.length, Math.max(0, range?.start ?? value.length))
  const end = Math.min(value.length, Math.max(start, range?.end ?? start))
  const room = limit == null ? spoken.length : Math.max(0, limit - value.length + end - start)
  const addition = spoken.slice(0, room).replace(/[\uD800-\uDBFF]$/, '')
  const before = value.slice(0, start) + addition
  const after = value.slice(addition ? end : start)
  return { before, after, truncated: addition.length < spoken.length }
}

let sequence = 0
export function listen(bridge: ReturnType<typeof nativeRemote>, show: (state: Listening) => void,
  complete: (result: ChatSpeech) => void) {
  const id = String(++sequence)
  let state: Listening = { id, phase: 'preparing', text: '' }
  let closed = false
  let released = false
  function close() {
    closed = true
    subscription.remove()
  }
  function fail() {
    if (closed) return
    close()
    void bridge.endChatDictation(id, false).catch(() => {})
    complete({ id, phase: 'failed', text: state.text })
  }
  const subscription = bridge.addListener('chatSpeech', event => {
    if (closed || event.id !== id) return
    if (event.phase === 'listening') {
      if (state.phase !== 'preparing') return
      state = { ...state, phase: 'listening', started: Date.now() }
    } else if (event.phase === 'partial') {
      state = { ...state, text: event.text ?? '' }
    } else {
      close()
      complete({ ...event, text: event.text || state.text })
      return
    }
    show(state)
    if (released && state.phase === 'listening') finish()
  })
  show(state)
  void bridge.startChatDictation(id).then(ok => { if (!ok) fail() }, fail)
  function finish() {
    if (closed || state.phase !== 'listening') return
    state = { ...state, phase: 'finishing' }
    show(state)
    haptic('light')
    void bridge.endChatDictation(id, true).catch(fail)
  }
  return {
    finish,
    release() { released = true; finish() },
    cancel() {
      if (closed) return
      close()
      void bridge.endChatDictation(id, false).catch(() => {})
    },
  }
}

export function notice({ phase, text }: ChatSpeech) {
  if (phase === 'permission' || phase === 'microphone') {
    const permission = phase === 'permission' ? '语音识别' : '麦克风'
    Alert.alert('无法开始听写', '请在系统设置中允许 Clef 使用' + permission + '。', [
      { text: '取消', style: 'cancel' },
      { text: '打开设置', onPress: () => { void Linking.openSettings().catch(() => {}) } },
    ])
  } else if (phase === 'unavailable') {
    Alert.alert('本机暂不支持普通话听写', '请使用系统键盘上的听写按钮，或检查系统的中文听写设置。')
  } else if (phase === 'failed') {
    Alert.alert('听写中断', text ? '已保留识别到的文字。' : '请检查麦克风后重试，或使用系统键盘听写。')
  } else if (phase === 'done' && !text) {
    Alert.alert('没有听清', '请再试一次。')
  }
}

export function useDictation(client: Client | undefined, id: string, field: TextInputProps) {
  const [state, show] = useState<Listening>()
  const run = useRef<ReturnType<typeof listen> | undefined>(undefined)
  const cursor = useRef<Range | undefined>(undefined)
  const [restore, setRestore] = useState<Range>()
  const latest = useRef(field)
  const local = client?.local
  const value = field.value ?? ''
  const enabled = field.editable !== false && client?.device?.access !== 'readOnly'
  useLayoutEffect(() => {
    latest.current = field
    if (restore) setRestore(undefined)
  })
  useLayoutEffect(() => {
    cursor.current = undefined
  }, [local, id, enabled])
  useLayoutEffect(() => {
    if (state && !run.current) show(undefined)
    if (!value) cursor.current = undefined
    return () => {
      run.current?.cancel()
      run.current = undefined
    }
  }, [local, id, enabled, value])

  function start() {
    if (!enabled || run.current) return
    const bridge = nativeRemote()
    if (typeof bridge.startChatDictation !== 'function') {
      Alert.alert('请更新 Clef 手机端后使用听写')
      return
    }
    const selection = cursor.current
    const session = client?.selected
    Keyboard.dismiss()
    haptic('light')
    run.current = listen(bridge, show, result => {
      run.current = undefined
      show(undefined)
      if (client ? client.local !== local || client.selected !== session || client.device?.access === 'readOnly' ||
          ((client.activeEphemeral?.drafts ?? client.local.drafts)[id]?.text ?? '') !== value : latest.current.value!==value) return
      const text = result.text?.trim()
      if (text) {
        const { before, after, truncated } = insertSpeech(value, selection, text, field.maxLength)
        cursor.current = { start: before.length, end: before.length }
        if (before + after !== value) latest.current.onChangeText?.(before + after)
        setRestore(cursor.current)
        if (truncated) return Alert.alert('已达到输入长度上限', '超出限制的听写文字未插入。')
      } else setRestore(selection)
      notice(result)
    })
  }

  return {
    enabled, state, start, restore,
    select(range: Range) { if (!run.current) cursor.current = range },
    preview: state && insertSpeech(value, cursor.current, state.text, field.maxLength),
    finish() { run.current?.finish() },
    release() { run.current?.release() },
    cancel() {
      run.current?.cancel()
      run.current = undefined
      setRestore(cursor.current)
      show(undefined)
    },
  }
}
