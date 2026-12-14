import { useRef, useState, type ReactNode } from 'react'
import { Keyboard, Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { Client } from './client'
import { colors } from './theme'
import { computerName } from './transport'
import { Icon, s, type SymbolName } from './ui'
import { effectiveSort, labels, modes, sorts, type ListView } from './session-list'

type Anchor = { x: number, y: number, width: number, height: number }

function DevicePopup({ label, trigger, children }: {
  label: string, trigger: ReactNode, children(close: () => void): ReactNode
}) {
  const button = useRef<React.ComponentRef<typeof Pressable>>(null)
  const [anchor, setAnchor] = useState<Anchor>()
  const window = useWindowDimensions(), insets = useSafeAreaInsets()
  const close = () => setAnchor(undefined)
  function open() {
    Keyboard.dismiss()
    button.current?.measureInWindow((x, y, width, height) => setAnchor({ x, y, width, height }))
  }
  const width = Math.min(window.width - 32, (anchor?.width ?? 0) + 54)
  const left = anchor ? Math.max(10, Math.min(window.width - width - 10, anchor.x)) : 0
  const bottom = anchor ? window.height - anchor.y + 5 : 0
  return <>
    <Pressable ref={button} accessibilityLabel={label} accessibilityRole="button" accessibilityState={{ expanded: !!anchor }}
      onPress={open} style={({ pressed }) => [s.drawerTap, styles.device, (pressed || !!anchor) && styles.selected]}>
      {trigger}
    </Pressable>
    {anchor && <Modal transparent animationType="none" onRequestClose={close} onOrientationChange={event => {
      if ((event.nativeEvent.orientation === 'landscape') !== (window.width > window.height)) close()
    }}>
      <Pressable style={StyleSheet.absoluteFill} accessibilityLabel="收起菜单" onPress={close}/>
      <View style={[styles.popup, { left, width, bottom, maxHeight: anchor.y - insets.top - 12 }]}>
        <ScrollView keyboardShouldPersistTaps="handled" bounces={false}>{children(close)}</ScrollView>
      </View>
    </Modal>}
  </>
}

const icons: Record<ListView['mode'] | ListView['sort'], SymbolName> = {
  project: 'folder', repo: 'externaldrive', environment: 'desktopcomputer', status: 'waveform.path.ecg',
  time: 'clock', none: 'list.bullet', manual: 'line.3.horizontal', updated: 'clock.arrow.circlepath',
  created: 'calendar', title: 'textformat.abc',
}
function Choice({ label, icon, selected, detail, expanded, onPress }: {
  label: string, icon: SymbolName, selected?: boolean, detail?: string, expanded?: boolean, onPress?: () => void
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={detail ? label + '，' + detail : label} accessibilityState={{ selected, expanded, disabled: !onPress }} disabled={!onPress}
    onPress={onPress} style={[s.row, styles.option, selected && {backgroundColor:colors.selection}]}>
    <Icon name={icon} size={16} color={colors.soft}/>
    <Text style={[s.drawerLabel, { flex: 1 }, selected && styles.strong]}>{label}</Text>
    {detail && <Text style={s.caption}>{detail}</Text>}
    {selected == null && onPress && <Icon name={expanded ? 'chevron.up' : detail ? 'chevron.down' : 'chevron.right'} size={12} color={colors.muted}/>}
    {selected && <Icon name="checkmark" color={colors.blue} size={14}/>}
  </Pressable>
}

export function ViewOptions({ view, setView, edit, manage }: {
  view: ListView, setView(change: Partial<ListView>): void, edit?: () => void, manage(): void
}) {
  const locked = view.mode === 'time' || view.mode === 'status'
  const sort = effectiveSort(view)
  return <>
    <Text style={[s.muted,styles.menuTitle]}>分组方式</Text>
    <View style={{gap:8}}>
      {[modes.slice(0,3),modes.slice(3)].map(group => <View key={group[0]} style={[s.row,{gap:8}]}>
        {group.map(mode => {
          const selected = view.mode === mode
          const color = selected ? colors.blue : colors.ink
          return <Pressable key={mode} accessibilityRole="button" accessibilityState={{selected}} onPress={()=>setView({mode})}
            style={[s.tap,{flex:1, gap:6, height:64, borderRadius:14, backgroundColor:selected ? colors.selection : colors.rail}]}>
            <Icon name={icons[mode]} size={18} color={color}/><Text style={[s.drawerLabel,{color}]}>{labels[mode]}</Text>
          </Pressable>
        })}
      </View>)}
    </View>
    <Text style={[s.muted,styles.menuTitle,{marginTop:10}]}>排序方式</Text>
    {locked && <Text style={[s.caption, styles.menuTitle]}>按{labels[view.mode]}分组时，固定按最近更新排列。</Text>}
    {sorts.map(key => <View key={key} style={{opacity:locked && sort!==key ? .4 : 1}}>
      <Choice label={labels[key]} icon={icons[key]} selected={sort===key} onPress={locked ? undefined : ()=>setView({sort:key})}/>
    </View>)}
    <View style={s.line}/>
    {sort === 'manual' && edit && <Choice icon="line.3.horizontal" label="调整顺序" onPress={edit}/>}
    <Choice icon="folder" label="管理项目与会话" onPress={manage}/>
  </>
}

export function DrawerFooter({ client, path, settings }: { client: Client, path: string, settings(): void }) {
  const name = client.current ? computerName(client.current, client.computers) : '未选择电脑'
  const state = client.online ? '已连接' : client.connecting ? '连接中' : '未连接'
  const device = <View>
    <Icon name="laptopcomputer" size={19}/>
    <View style={[styles.dot, { backgroundColor: client.online ? colors.green : client.connecting ? colors.amber : colors.muted }]}/>
  </View>
  const summary = <>{device}<Text numberOfLines={1} style={[styles.host, styles.strong]}>{name}</Text></>
  return <View style={[s.row, styles.footer]}>
    <DevicePopup label={name + '，' + state + (client.online ? '，' + path + '，已加密' : '') + '，查看连接详情'}
      trigger={<>{summary}{client.online ? <Icon name="lock" size={12} color={colors.soft}/> : <Text style={s.caption}>{state}</Text>}</>}>
      {close => <View style={{ paddingHorizontal: 8 }}>
        <View style={s.row}>{summary}<View style={{ flex: 1 }}/><Pressable accessibilityLabel="关闭详情" style={s.tap} onPress={close}>
          <Icon name="xmark" color={colors.muted} size={14}/></Pressable></View>
        <View style={s.line}/>
        <Detail icon={client.online ? 'checkmark.circle' : 'circle'} label="连接状态" value={state}/>
        {client.online && <>
          <Detail icon={client.route.kind === 'relay' ? 'network' : 'wifi'} label="连接方式" value={path}/>
          <Detail icon="lock" label="传输安全" value="已加密"/>
        </>}
      </View>}
    </DevicePopup>
    <Pressable style={s.tap} accessibilityRole="button" accessibilityLabel="设置" onPress={settings}><Icon name="gearshape" size={18}/></Pressable>
  </View>
}

function Detail({ icon, label, value }: { icon: SymbolName, label: string, value: string }) {
  return <View style={[s.row, { minHeight: 36 }]}>
    <Icon name={icon} size={15} color={colors.soft}/><Text style={[s.muted, { flex: 1 }]}>{label}</Text>
    <Text style={styles.host}>{value}</Text>
  </View>
}

const styles = StyleSheet.create({
  popup: { position: 'absolute', backgroundColor: colors.surface, padding: 5, borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line, shadowColor: '#000', shadowRadius: 16,
    shadowOffset: { width: 0, height: 5 }, shadowOpacity: 0.15 },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line, paddingTop: 2 },
  device: { flex: 1, flexDirection: 'row', gap: 9, minHeight: 44, justifyContent: 'flex-start' },
  option: { paddingHorizontal: 10, minHeight: 44, borderRadius: 10 },
  selected: { backgroundColor: colors.rail, borderRadius: 10 },
  menuTitle: { paddingVertical: 8, paddingHorizontal: 10 },
  dot: { position: 'absolute', width: 9, height: 9, borderRadius: 5, bottom: -1, right: -1, borderWidth: 1, borderColor: colors.surface },
  host: { fontSize: 14, color: colors.ink, flexShrink: 1 },
  strong: { fontWeight: '600' },
})
