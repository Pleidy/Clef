import { useEffect, useRef } from 'react'
import { Icon, s, type SymbolName } from './ui'
import { colors as c } from './theme'
import { Animated, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { nativeRemote, type FileItem } from '../modules/clef-remote'

function bytes(n: number) {
  return n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KiB' : (n / 1048576).toFixed(1) + ' MiB'
}
const labels = {
  queued: '等待发送',
  progress: '传输中',
  paused: '已暂停',
  confirm: '等待蜂窝网络确认',
  done: '已完成',
  cancelled: '已停止',
}
export function RemoteTransferSheet({
  items,
  notice,
  close,
}: {
  items: FileItem[]
  notice?: string
  close: () => void
}) {
  const remote = nativeRemote()
  function action(name: string, kind: Parameters<typeof remote.transfer>[0], icon: SymbolName, id = 0) {
    const tile = kind === 'photos' || kind === 'files'
    const row = kind === 'read' || kind === 'write'
    const color = kind === 'cancel' ? c.red : c.blue
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => void remote.transfer(kind, id)}
        style={({ pressed }) => [
          s.row,
          tile ? styles.tile : row ? s.option : styles.small,
          { opacity: pressed ? 0.5 : 1 },
        ]}
      >
        <Icon name={icon} size={tile ? 25 : row ? 19 : 14} color={color} />
        <Text style={tile || row ? s.text : [s.kicker, { color }]}>{name}</Text>
        {row && (
          <View style={{ marginLeft: 'auto' }}>
            <Icon name="chevron.right" color={c.muted} size={12} />
          </View>
        )}
      </Pressable>
    )
  }
  return (
    <View style={StyleSheet.absoluteFill} accessibilityViewIsModal onAccessibilityEscape={close}>
      <Pressable style={[StyleSheet.absoluteFill, { backgroundColor: '#0006' }]} accessibilityLabel="关闭传输面板" onPress={close}/>
      <SafeAreaView edges={['top']} style={{ flex: 1, marginTop: 24 }} pointerEvents="box-none">
        <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: c.rail, borderTopLeftRadius: 24, borderTopRightRadius: 24, overflow: 'hidden' }}>
          <View style={styles.grabber} />
          <View style={s.top}>
            <Text style={s.title}>传输与剪贴板</Text>
            <Pressable onPress={close} style={s.tap}>
              <Text style={[s.title, { color: c.blue }]}>完成</Text>
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={s.content}>
            <View style={s.row}>
              {action('发送照片', 'photos', 'photo.on.rectangle')}
              {action('发送文件', 'files', 'folder')}
            </View>
            <View style={{ gap: 7 }}>
              <Text style={s.kicker}>剪贴板</Text>
              <View style={[s.panel, { paddingVertical: 1, gap: 0 }]}>
                {action('获取电脑剪贴板', 'read', 'arrow.down.doc')}
                <View style={s.line} />
                {action('发送手机剪贴板', 'write', 'arrow.up.doc')}
              </View>
              <Text style={s.caption}>仅在点按时读取，支持文本、图片和文件。</Text>
            </View>
            {!!notice && (
              <Text accessibilityLiveRegion="polite" style={[s.muted, { color: c.blue }]}>
                {notice}
              </Text>
            )}
            <Text style={s.kicker}>本次传输 · {items.length}</Text>
            {!items.length && (
              <View style={[s.panel, { alignItems: 'center' }]}>
                <Icon name="tray" color={c.soft} size={28} />
                <Text style={s.muted}>从手机发送，或在电脑托盘中选择「传文件」。</Text>
              </View>
            )}
            {items.map((item) => {
              const { id, state, outgoing, offset, size } = item
              const done = state === 'done'
              const percent = done ? 100 : Math.min(100, Math.floor((offset * 100) / Math.max(size, 1)))
              return (
                <View key={id} style={[s.panel, { gap: 10 }]}>
                  <View style={s.row}>
                    <Icon name={outgoing ? 'arrow.up.circle' : 'arrow.down.circle'} color={c.blue} />
                    <Text numberOfLines={2} style={[s.responseTitle, { flex: 1 }]}>
                      {item.name}
                    </Text>
                    <Text style={[s.caption, styles.badge, { color: done ? c.green : c.soft }]}>
                      {labels[state]}
                    </Text>
                  </View>
                  <Progress percent={percent} done={done} />
                  <View style={s.row}>
                    <Text style={[s.caption, { flex: 1 }]}>
                      {outgoing ? '发送' : '接收'} · {bytes(offset)} / {bytes(size)}
                    </Text>
                    <Text style={s.kicker}>{percent}%</Text>
                  </View>
                  {state !== 'cancelled' && !(done && outgoing) && (
                    <View style={[s.wrap, { justifyContent: 'flex-end' }]}>
                      {done && !outgoing && item.image && action('保存到相册', 'save', 'photo', id)}
                      {done && !outgoing && action('共享文件', 'share', 'square.and.arrow.up', id)}
                      {state === 'progress' && action('暂停', 'pause', 'pause.fill', id)}
                      {(state === 'paused' || state === 'confirm') && action('继续', 'resume', 'play.fill', id)}
                      {!done && action('取消', 'cancel', 'xmark', id)}
                    </View>
                  )}
                </View>
              )
            })}
          </ScrollView>
        </SafeAreaView>
      </SafeAreaView>
    </View>
  )
}
function Progress({ percent, done }: { percent: number; done: boolean }) {
  const progress = useRef(new Animated.Value(0)).current
  useEffect(() => {
    const animation = Animated.timing(progress, { toValue: percent, duration: 180, useNativeDriver: false })
    animation.start()
    return () => animation.stop()
  }, [percent, progress])
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: 100, now: percent }}
      style={styles.track}
    >
      <Animated.View
        style={{
          height: 5,
          borderRadius: 3,
          backgroundColor: done ? c.green : c.blue,
          width: progress.interpolate({ inputRange: [0, 100], outputRange: ['0%', '100%'] }),
        }}
      />
    </View>
  )
}
const styles = StyleSheet.create({
  grabber: { alignSelf: 'center', width: 36, height: 5, borderRadius: 3, marginTop: 8, backgroundColor: c.line },
  tile: {
    flex: 1,
    backgroundColor: c.surface,
    paddingHorizontal: 14,
    paddingVertical: 18,
    borderRadius: 18,
    flexDirection: 'column',
    alignItems: 'flex-start',
  },
  small: { backgroundColor: c.rail, borderRadius: 18, gap: 5, minHeight: 36, paddingHorizontal: 13 },
  badge: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    backgroundColor: c.rail,
    borderRadius: 12,
    overflow: 'hidden',
  },
  track: { height: 5, borderRadius: 3, backgroundColor: c.active, overflow: 'hidden' },
})
