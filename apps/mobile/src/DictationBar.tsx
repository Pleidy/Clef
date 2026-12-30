import { useEffect, useState, type ReactNode } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'
import { nativeRemote } from '../modules/clef-remote'
import { useEffects } from './Motion'
import { colors } from './theme'
import { Icon, s, Tap } from './ui'
import type { useDictation } from './useDictation'

function Meter({ id }: { id: string }) {
  const { motion } = useEffects()
  const [width, measure] = useState(0)
  const count = Math.max(1, Math.floor(width / 5))
  const [bars, update] = useState<number[]>([])
  useEffect(() => {
    if (!motion) return
    const sub = nativeRemote().addListener('chatLevel', event => {
      if (event.id !== id) return
      const level = Math.min(1, Math.sqrt(event.rms * 6))
      update(last => [...last, level].slice(-count))
    })
    return () => sub.remove()
  }, [id, count, motion])
  return <View accessible={false} onLayout={e => measure(e.nativeEvent.layout.width)}
    style={[s.row, { flex: 1, height: 26, gap: 0, justifyContent: 'space-between', overflow: 'hidden' }]}>
    {Array.from({ length: count }, (_, i) => {
      const level = motion ? bars[bars.length - count + i] ?? 0 : [0, .3, .55, .25, .1][i % 5]
      return <View key={i} style={{ width: 2.5, height: 5 + 20 * level, borderRadius: 2, backgroundColor: colors.blue }}/>
    })}
  </View>
}

function Timer({ started, running }: { started: number, running: boolean }) {
  const [seconds, change] = useState(0)
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => change(Math.max(0, Math.floor((Date.now() - started) / 1000))), 1000)
    return () => clearInterval(timer)
  }, [started, running])
  return <Text style={[s.muted, { fontVariant: ['tabular-nums'] }]}>
    {String(Math.floor(seconds / 60)).padStart(2, '0')}:{String(seconds % 60).padStart(2, '0')}
  </Text>
}

export function DictationBar({ state, preview, cancel, finish, children }: ReturnType<typeof useDictation> & { children?:ReactNode }) {
  if (!state || !preview) return null
  const listening = state.phase === 'listening'
  const status = state.phase === 'preparing' ? '准备听写…' : listening ? '请开始说话…' : '正在整理文字…'
  return <>
    <Text accessibilityLabel={'听写内容，' + (state.text || status)} numberOfLines={4} ellipsizeMode="head"
      style={[s.text, { marginHorizontal: 14, marginTop: 9, lineHeight: 24 }]}>
      {preview.before || preview.after ? <>
        {preview.before}<Text style={{color:colors.blue}}>▏</Text>{preview.after.length > 24 ? preview.after.slice(0, 24) + '…' : preview.after}
      </> : <Text style={{color:colors.muted}}>{status}</Text>}
    </Text>
    <View style={[s.row, { gap: 8 }]}>
      <Tap accessibilityLabel="取消听写" onPress={cancel} style={s.tap}><Icon name="xmark" size={17}/></Tap>
      <Meter id={state.id}/>
      {state.started != null && <Timer started={state.started} running={listening}/>}
      {children}
      <Tap accessibilityLabel={listening ? '完成听写' : status} accessibilityHint="保留文字，不发送"
        style={s.tap} disabled={!listening} onPress={finish}>
        <View style={[s.send, { backgroundColor: listening ? colors.send : colors.disabled }]}>
          {listening ? <Icon name="checkmark" size={18} color={colors.onPrimary}/> : <ActivityIndicator color={colors.muted}/>}
        </View>
      </Tap>
    </View>
  </>
}
