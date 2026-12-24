import { stateLabel } from './session-list'
import type { ComponentProps } from 'react'
import { Pressable, StyleSheet, Text, View, type ColorValue } from 'react-native'
import { SymbolView } from 'expo-symbols'
import { colors as c, sizes } from './theme'

export const { ink, accent, amber: orange, muted } = c
export const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: c.surface },
  content: { paddingHorizontal: 18, paddingBottom: 28, gap: 16 },
  composerCard: {marginHorizontal:12,marginTop:4,marginBottom:8,flexShrink:1,maxHeight:'100%',
    borderRadius:28,borderWidth:1,borderColor:c.line,backgroundColor:c.surface,
    boxShadow:'0 3px 15px rgba(0,0,0,.07)',paddingHorizontal:8},
  chatContent: { paddingHorizontal: 16, paddingBottom: 16, gap: 12 },
  prompt: { alignSelf: 'flex-end', borderRadius: 16, backgroundColor: c.promptBackground,
    maxWidth: '89%', paddingVertical: 8, paddingHorizontal: 12 },
  promptText: { fontSize: 16, lineHeight: 25, color: ink },
  response: { fontSize: 16, lineHeight: 25, color: ink },
  responseTitle: { fontSize: 16, lineHeight: 24, fontWeight: '600', color: ink },
  activityRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 28 },
  drawerLabel: { fontSize: 15, lineHeight: 21, color: ink },
  drawerAction: { minHeight: 44, gap: 9 },
  drawerTap: { minWidth: 44, minHeight: 38, alignItems: 'center', justifyContent: 'center' },
  navButton: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center',
    backgroundColor: c.surface, shadowColor: '#182842', shadowOpacity: .11, shadowRadius: 8, shadowOffset: {width: 0, height: 3} },
  top: { paddingHorizontal: 18, minHeight: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  col: { flex: 1, gap: 5 },
  heading: { fontSize: sizes.h1, fontWeight: '700', letterSpacing: -0.8, color: ink },
  title: { fontSize: sizes.h2, lineHeight: 26, fontWeight: '600', color: ink },
  text: { fontSize: sizes.body, lineHeight: 25, color: ink },
  mono: { fontFamily: 'Menlo', fontSize: 13, lineHeight: 20, color: ink },
  caption: { fontSize: sizes.small, lineHeight: 20, color: muted },
  kicker: { fontSize: sizes.small, lineHeight: 18, color: accent, fontWeight: '600', letterSpacing: 0 },
  panel: { backgroundColor: c.surface, borderRadius: 18, borderWidth: 1, borderColor: c.line, gap: 14, padding: 17 },
  inset: { padding: 13, backgroundColor: c.rail, gap: 6, borderRadius: 13 },
  circle: { width: 44, height: 44, borderRadius: 22, backgroundColor: c.active, alignItems: 'center', justifyContent: 'center' },
  action: { backgroundColor: accent, paddingHorizontal: 16, minHeight: 51, borderRadius: 26, alignItems: 'center', justifyContent: 'center' },
  label: { fontSize: 16, fontWeight: '600', color: c.surface },
  input: { paddingHorizontal: 14, paddingVertical: 13, backgroundColor: c.rail, fontSize: 16, borderRadius: 14, color: ink },
  line: { height: StyleSheet.hairlineWidth, backgroundColor: c.line },
  tap: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' },
  option: { minHeight: 54, gap: 11, flexDirection: 'row', alignItems: 'center' },
  muted: { color: muted, fontSize: 14, lineHeight: 21 },
  card: { padding: 16, gap: 14, borderRadius: 18, backgroundColor: c.rail },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: c.rail, borderRadius: 10,
    paddingHorizontal: 11, minHeight: 44 },
  wrap: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  notice: { marginHorizontal: 21, backgroundColor: c.active, borderRadius: 14, padding: 12, marginVertical: 8 },
})
export type SymbolName = ComponentProps<typeof SymbolView>['name']
export function Icon({ name, color = accent, size = 20 }: { name: SymbolName, color?: ColorValue, size?: number }) {
  return <SymbolView name={name} size={size} tintColor={color} weight="medium" />
}
export function Button({ title, onPress, disabled, quiet, danger, icon }: {
  title: string, onPress: () => void, disabled?: boolean, quiet?: boolean, danger?: boolean, icon?: SymbolName
}) {
  const color = danger ? c.red : quiet ? accent : c.surface
  return <Pressable accessibilityRole="button" accessibilityLabel={title} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [s.row, s.action, quiet && { backgroundColor: c.active }, danger && { backgroundColor: c.rail },
      { opacity: disabled ? 0.45 : pressed ? 0.7 : 1 }]}>
    {icon && <Icon name={icon} color={color}/>}<Text style={[s.label, { color }]}>{title}</Text>
  </Pressable>
}
export function Status({ value }: { value: string }) {
  const waiting = value === 'waiting'
  const color = waiting ? orange : value === 'failed' ? c.red : value === 'succeeded' ? c.green : accent
  return <View style={[s.row, { backgroundColor: c.rail, borderRadius: 13, gap: 6, paddingHorizontal: 10, paddingVertical: 4 }]}>
    <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: color }}/>
    <Text style={{ color, fontSize: 13, fontWeight: '600' }}>{stateLabel(value)}</Text>
  </View>
}
