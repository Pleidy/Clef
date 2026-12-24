import { useEffect, useMemo, useState } from 'react'
import {
  ActionSheetIOS,
  Alert,
  ScrollView,
  ActivityIndicator,
  StatusBar,
  useWindowDimensions,
  type ViewProps,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import { requireNativeView } from 'expo'
import { Icon, Button, s, type SymbolName } from './ui'
import { colors as c } from './theme'
import { SafeAreaView } from 'react-native-safe-area-context'
import {
  nativeRemote,
  remoteView,
  type Activity,
  type FileItem,
  type Connection,
  type VideoStatus,
} from '../modules/clef-remote'
import type { Computer } from './transport'
import { connectRemote } from './remote'
import { useDismissal, useEffects } from './Motion'
import { RemoteTransferSheet } from './RemoteTransferSheet'
import { RemoteKeyboardBar } from './RemoteKeyboardBar'

const stages: Record<string, string> = {
  waiting: '握手成功 · 正在启动采集',
  receiving: '等待首帧',
  decoding: '正在解码',
  displaying: '正在显示首帧',
  playing: '画面已显示',
  off: '仅触控板',
}
const errors: Record<string, string> = {
  permission: '请在 Mac 系统设置中允许 Clef 录制屏幕，再重新打开 Clef。',
  display: '找不到显示器，请检查显示器连接。',
  capture: '屏幕采集失败，请检查 Mac 屏幕录制权限后重试。',
  encoder: 'Mac 视频编码失败，请降低画质重试。',
  crop: '画面裁剪失败，请重新开启画面。',
  decode: '视频解码失败，请重新开启画面。',
  render: '已解码，但画面无法显示。',
  metadata: '电脑没有返回画面信息。',
  transport: '未收到视频分片，请检查网络。',
  assembly: '视频分片不完整，请尝试省流量模式。',
  unsupported: '电脑当前不支持画面传输。',
}
const Glass = requireNativeView<ViewProps>('ClefRemoteGlass')
const labels: Record<Connection, string> = {
  unauthorized: '请在电脑端“设置 → 远程控制”授权本机',
  connecting: '正在连接电脑…',
  reconnecting: '连接中断，正在重连…',
  connected: '已连接',
  permission: '请在 Mac 上允许 Clef 使用辅助功能',
  offline: '连接已断开，请检查局域网或 Tailscale',
  replaced: '本次控制已结束',
  closed: '已断开',
}
export function RemoteControl({
  computer,
  close,
  settings,
}: {
  computer?: Computer
  close(): void
  settings(): void
}) {
  const [state, set] = useState<Connection>('connecting')
  const [video, stats] = useState<VideoStatus>()
  const [trackpad, mode] = useState(false)
  const [quality, preset] = useState('default')
  const [keyboard, toggle] = useState(false)
  const [activity, change] = useState<Activity>({})
  const [items, files] = useState<FileItem[]>([])
  const {motion}=useEffects()
  const { modal, dismiss } = useDismissal()
  const [sheet, show] = useState(false)
  const listening = activity.phase === 'listening' || activity.phase === 'preparing'
  const [collapsed, fold] = useState(false)
  const { width } = useWindowDimensions()
  const [attempt, retry] = useState(0)
  const enabled = !!(computer?.remoteEnabled && computer.remotePort)
  const Pad = useMemo(() => (enabled ? remoteView() : undefined), [enabled])
  const routes = JSON.stringify(computer?.remoteCandidates)
  useEffect(() => {
    if (!computer || !enabled) return
    let current = true
    const remote = nativeRemote()
    const sub = remote.addListener('status', (e) => {
      if (!current) return
      set(e.state)
      if (e.state !== 'connected' && e.state !== 'permission') {
        stats(undefined)
        fold(false)
        change({})
        show(false)
        toggle(false)
      }
    })
    const telemetry = remote.addListener('video', (value) => {
      if (current) stats(value)
    })
    change({})
    files([])
    const events = remote.addListener('activity', (e) => {
      if (!current) return
      const item = e.item
      if (item) {
        files((old) => [item, ...old.filter((f) => f.id !== item.id)])
        if (item.state === 'confirm')
          Alert.alert(
            '使用蜂窝网络接收？',
            item.name + ' · ' + Math.ceil(item.size / 1048576) + ' MiB，可能产生流量费用。',
            [
              {
                text: '取消',
                style: 'cancel',
                onPress: () => {
                  if (current) void remote.transfer('cancel', item.id)
                },
              },
              {
                text: '继续',
                onPress: () => {
                  if (current) void remote.transfer('resume', item.id)
                },
              },
            ],
          )
        if (item.state === 'done' && !item.outgoing)
          change((old) => ({ ...old, notice: '已收到文件，可在传输面板中查看。' }))
      } else change((old) => ({ ...old, ...e }))
    })
    stats(undefined)
    preset('default')
    set('connecting')
    void connectRemote(computer).catch(() => {
      if (current) set('offline')
    })
    return () => {
      current = false
      sub.remove()
      telemetry.remove()
      events.remove()
      void remote.disconnect()
    }
  }, [
    computer?.deviceId,
    computer?.remotePort,
    computer?.relay,
    computer?.credential?.generation,
    computer?.credential?.deploymentId,
    enabled,
    routes,
    attempt,
  ])
  const connected = (state === 'connected' || state === 'permission') && !!enabled
  const control = connected && state === 'connected'
  const viewing = connected && !!video?.screen
  const grades = [
    ['default', '跟随电脑'],
    ['auto', '自动'],
    ['high', '高清'],
    ['balanced', '均衡'],
    ['saver', '省流量'],
  ]
  function choose(title: string, items: string[], select: (index: number) => void) {
    ActionSheetIOS.showActionSheetWithOptions(
      { title, options: [...items, '取消'], cancelButtonIndex: items.length },
      (index) => {
        if (index < items.length) select(index)
      },
    )
  }
  const remote = nativeRemote
  const [key, code] = (video?.error ?? '').split(':')
  const failure = key ? (errors[key] ?? '画面传输中断，请重试。') + (code ? ' (' + code + ')' : '') : ''
  const route = video?.relayed
    ? '公网中继'
    : video
      ? { lan: '局域网', wifi: 'Tailscale', cellular: '移动网络' }[video.route]
      : '直连'
  const stage = video ? stages[video.stage] : '握手成功'
  const monitor = video?.displays.find((d) => d.id === video.selected)
  const synced = computer?.remoteSyncedAt ? new Date(computer.remoteSyncedAt).toLocaleString() : '尚无同步记录'
  function details() {
    Alert.alert(
      computer?.name ?? '连接详情',
      [
        failure || stage,
        [route, video?.transport, video?.codec?.toUpperCase()].filter(Boolean).join(' · '),
        video && video.rtt + ' ms · ' + video.fps + ' FPS',
        monitor?.name,
        '远控端口 ' +
          (computer?.remotePort ?? '—') +
          ' · 候选地址 ' +
          (computer?.remoteCandidates?.length ?? 0) +
          ' 个',
        '上次同步 ' + synced,
      ]
        .filter(Boolean)
        .join('\n'),
    )
  }
  function unlock() {
    toggle(false)
    void remote().unlock()
  }
  function more() {
    const menu: [string, () => void][] = [
      [
        '画质 · ' + grades.find(([k]) => k === quality)?.[1],
        () =>
          choose(
            '画质',
            grades.map((g) => g[1]),
            (n) => {
              preset(grades[n][0])
              if (viewing || failure) void remote().screen(true, grades[n][0])
            },
          ),
      ],
      [viewing ? '关闭画面，使用触控板' : '开启画面', () => void remote().screen(!viewing, quality)],
    ]
    if (video && video.displays.length > 1)
      menu.push([
        '显示器 · ' + (video.pinned ? monitor?.name : '跟随指针'),
        () =>
          choose(
            '切换显示器',
            ['跟随指针', ...video.displays.map((d) => d.name)],
            (n) => void remote().display(n ? video.displays[n - 1].id : 0),
          ),
      ])
    if (control)
      menu.push([activity.privacy ? '关闭隐私屏' : '开启隐私屏', () => void remote().privacy(!activity.privacy)])
    if (control && activity.locked) menu.push(['唤醒并解锁', unlock])
    menu.push(['连接详情', details], ['断开控制', close])
    choose(
      computer?.name ?? '控制电脑',
      menu.map((x) => x[0]),
      (n) => menu[n][1](),
    )
  }
  function icon(name: SymbolName, label: string, action: () => void, on = false) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected: on }}
        onPress={action}
        style={({ pressed }) => [
          styles.icon,
          on && { backgroundColor: c.selection },
          pressed && { opacity: 0.48 },
        ]}
      >
        <Icon name={name} size={18} color={on ? c.blue : c.ink} />
      </Pressable>
    )
  }
  function banner(symbol: SymbolName, text: string, action?: string, tap?: () => void) {
    return (
      <View style={[styles.pill, styles.banner]}>
        <Glass style={StyleSheet.absoluteFill} />
        <Icon name={symbol} size={16} />
        <Text numberOfLines={3} style={[s.caption, { color: c.ink, flexShrink: 1 }]}>
          {text}
        </Text>
        {action && (
          <Pressable hitSlop={9} onPress={tap}>
            <Text style={[s.kicker, { color: c.blue }]}>{action}</Text>
          </Pressable>
        )}
      </View>
    )
  }
  const phase = activity.phase
  const speech: Record<string, string> = {
    preparing: '准备离线听写…',
    finishing: '正在输入…',
    listening: activity.caption || '正在聆听…',
    microphone: '请允许访问麦克风',
    empty: '未识别到语音',
    blocked: '安全输入时无法听写',
  }
  const busy = enabled && state === 'connecting'
  const needsSetup = !enabled || state === 'unauthorized'
  const compact = width < 570
  const toolbar = (
    <View style={[styles.pill, { alignSelf: 'flex-end' }]}>
      <Glass style={StyleSheet.absoluteFill} />
      {control &&
        viewing &&
        icon(
          trackpad ? 'rectangle.and.hand.point.up.left' : 'hand.tap',
          trackpad ? '切换到触控' : '切换到触控板',
          () => mode(!trackpad),
          trackpad,
        )}
      {control && icon('keyboard', '键盘', () => toggle(!keyboard), keyboard)}
      {control &&
        !activity.locked &&
        icon(listening ? 'stop.fill' : 'mic', '听写', () => void remote().dictation(!listening), listening)}
      {icon(
        'arrow.up.arrow.down',
        '传输与剪贴板',
        () => {
          toggle(false)
          show(true)
        },
        sheet,
      )}
      {icon('ellipsis', '更多', more)}
      <View style={styles.divider} />
      {icon('chevron.up', '收起工具栏', () => fold(true))}
    </View>
  )
  return (
    <Modal {...modal} animationType={motion?'slide':'fade'} supportedOrientations={['portrait', 'landscape']} onRequestClose={close}>
      <StatusBar hidden />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: viewing ? '#090a0c' : c.rail }}>
        <View style={{ flex: 1 }}>
          {connected && Pad ? (
            <>
              <Pad
                style={StyleSheet.absoluteFill}
                keyboard={keyboard && control}
                trackpad={trackpad || video?.screen === false}
                pointerEvents={sheet || failure || !video || (video.screen && video.stage !== 'playing') ? 'none' : 'auto'}
              />
              {!viewing && video && !failure && control && (
                <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.center]}>
                  <Icon name="hand.draw" size={36} color={c.muted} />
                  <Text style={s.title}>触控板</Text>
                  <Text style={[s.muted, { textAlign: 'center' }]}>
                    单指移动 · 轻点点击 · 长按右键{'\n'}双指滚动 · 三指左右切桌面，上滑调度中心，下滑应用窗口
                  </Text>
                </View>
              )}
              <SafeAreaView pointerEvents="box-none" style={StyleSheet.absoluteFill}>
                <View
                  pointerEvents="box-none"
                  style={[styles.overlay, collapsed && { justifyContent: 'flex-end' }]}
                >
                  {collapsed ? (
                    <View style={[styles.pill, { alignSelf: 'flex-end' }]}>
                      <Glass style={StyleSheet.absoluteFill} />
                      {icon('ellipsis', '展开工具栏', () => fold(false))}
                    </View>
                  ) : (
                    <View
                      pointerEvents="box-none"
                      style={{
                        flexDirection: compact ? 'column' : 'row',
                        justifyContent: 'space-between',
                        gap: 7,
                      }}
                    >
                      <View style={[styles.pill, { alignSelf: 'flex-start' }]}>
                        <Glass style={StyleSheet.absoluteFill} />
                        {icon('chevron.left', '返回并断开', close)}
                        <View style={styles.divider} />
                        <Pressable
                          accessibilityLabel="连接详情"
                          style={[s.row, { paddingHorizontal: 12, minHeight: 40, gap: 6 }]}
                          onPress={details}
                        >
                          <Icon
                            name={
                              video?.relayed
                                ? 'globe'
                                : video?.route === 'cellular'
                                  ? 'antenna.radiowaves.left.and.right'
                                  : 'wifi'
                            }
                            color={failure ? c.amber : c.green}
                            size={15}
                          />
                          <Text style={[s.kicker, { fontVariant: ['tabular-nums'] }]}>
                            {video ? route + ' · ' + video.rtt + ' ms · ' + video.fps + ' FPS' : '握手成功'}
                          </Text>
                        </Pressable>
                      </View>
                      {toolbar}
                    </View>
                  )}
                  {!collapsed &&
                    viewing &&
                    video?.stage !== 'playing' &&
                    banner('display', [stage, video?.codec?.toUpperCase()].filter(Boolean).join(' · '))}
                  {!!failure &&
                    banner('exclamationmark.triangle', failure, '重试', () => void remote().screen(true, quality))}
                  {state === 'permission' && banner('eye', '仅查看 · 请在 Mac 上允许 Clef 使用辅助功能')}
                  {!!activity.locked && banner('lock', '电脑已锁屏', control ? '唤醒并解锁' : undefined, unlock)}
                  {!!activity.notice &&
                    banner('info.circle', activity.notice, '关闭', () =>
                      change((old) => ({ ...old, notice: undefined })),
                    )}
                  {!!phase && phase !== 'idle' && (
                    <View style={[styles.pill, styles.banner]}>
                      <Glass style={StyleSheet.absoluteFill} />
                      <View style={[s.row, { height: 22, gap: 3 }]}>
                        {[0.4, 0.72, 1, 0.55, 0.8, 0.4].map((v, n) => (
                          <View
                            key={n}
                            style={{
                              borderRadius: 2,
                              width: 3,
                              height: 4 + v * Math.min(18, (activity.rms ?? 0) * 160),
                              backgroundColor: c.blue,
                            }}
                          />
                        ))}
                      </View>
                      <Text style={[s.caption, { color: c.ink, flexShrink: 1 }]} numberOfLines={3}>
                        {speech[phase] || '请检查 Mac 语音权限和离线语言资源'}
                      </Text>
                      {icon(listening ? 'stop.fill' : 'xmark', listening ? '结束听写' : '关闭', () =>
                        listening ? void remote().dictation(false) : change((old) => ({ ...old, phase: 'idle' })),
                      )}
                    </View>
                  )}
                </View>
              </SafeAreaView>
            </>
          ) : (
            <View style={StyleSheet.absoluteFill}>
              <Glass style={StyleSheet.absoluteFill} />
              <SafeAreaView style={{ flex: 1 }}>
                <ScrollView contentContainerStyle={[styles.center, { flexGrow: 1, padding: 20 }]}>
                  <View
                    style={[s.panel, { width: '100%', maxWidth: 388, padding: 24, gap: 16 }]}
                  >
                    <View style={s.row}>
                      <View style={[s.circle, { backgroundColor: c.selection }]}>
                        {busy ? (
                          <ActivityIndicator color={c.blue} />
                        ) : (
                          <Icon name={needsSetup ? 'lock.shield' : 'wifi.slash'} color={c.blue} />
                        )}
                      </View>
                      <View style={s.col}>
                        <Text style={s.caption} numberOfLines={1}>
                          {computer?.name ?? '控制电脑'}
                        </Text>
                        <Text style={s.title}>
                          {!computer ? '请先配对电脑' : needsSetup ? '需要电脑授权' : labels[state]}
                        </Text>
                      </View>
                    </View>
                    <View style={s.line} />
                    <Text style={s.muted}>
                      {!computer
                        ? '进入「设置」扫码配对一台 Mac，再开启远程控制。'
                        : needsSetup
                          ? '1  在电脑打开「设置 → 远程控制」。\n2  开启「允许手机控制电脑」并授权本机。\n3  保持手机与电脑连接，等待授权同步。'
                          : busy
                            ? '正在查找可用连接并验证设备身份…'
                            : '请确认 Mac 已开启远程控制，并检查两端网络。'}
                    </Text>
                    {computer && <Text style={s.caption}>上次同步 · {synced}</Text>}
                    {needsSetup && (
                      <Button title={computer ? '查看电脑连接' : '前往配对'} icon="gearshape" onPress={() => dismiss(settings)} />
                    )}
                    {enabled && !busy && (
                      <Button
                        title={state === 'reconnecting' ? '立即重试' : '重新连接'}
                        icon="arrow.clockwise"
                        onPress={() => retry((x) => x + 1)}
                      />
                    )}
                    <Button title={busy ? '取消连接' : '返回'} quiet onPress={close} />
                  </View>
                </ScrollView>
              </SafeAreaView>
            </View>
          )}
        </View>
        {control && keyboard && <RemoteKeyboardBar />}
        {connected && sheet && (
          <RemoteTransferSheet items={items} notice={activity.notice} close={() => show(false)} />
        )}
      </KeyboardAvoidingView>
    </Modal>
  )
}
const styles = StyleSheet.create({
  center: { alignItems: 'center', justifyContent: 'center', gap: 10 },
  overlay: { flex: 1, paddingHorizontal: 10, paddingVertical: 8, gap: 8 },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 24,
    overflow: 'hidden',
    padding: 2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.line,
  },
  icon: { width: 41, height: 40, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  divider: { width: StyleSheet.hairlineWidth, height: 18, backgroundColor: c.line },
  banner: { alignSelf: 'center', maxWidth: 500, paddingHorizontal: 14, minHeight: 42, paddingVertical: 8, gap: 9 },
})
