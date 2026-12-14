import { Alert, Pressable, Text, View } from 'react-native'
import type { Execution } from '@clef/contracts'
import { approvalModes, permissionLabel, type ApprovalMode } from './permissions'
import { colors } from './theme'
import { Icon, s } from './ui'

export function PermissionChoices({ execution, session, close, change }: {
  execution: Execution, session: boolean, close(): void, change(mode: ApprovalMode): void
}) {
  const current = execution.permissionMode
  return <>
    {session && <Text style={[s.caption, { marginBottom: 8 }]}>当前为{permissionLabel(current)}。更改从下一条消息生效。</Text>}
    {approvalModes.map(({ id, icon, label, detail }) => {
      const selected = current === id
      const color = selected ? colors.blue : colors.ink
      const choose = () => {
        if (selected) return close()
        if (session || id === 'full-access') {
          Alert.alert('更改为' + label + '？', detail + (session ? ' 从下一条消息开始生效。' : ''), [
            { text: '取消', style: 'cancel' },
            { text: '确认更改', style: id === 'full-access' ? 'destructive' : 'default', onPress: () => change(id) },
          ])
        } else change(id)
      }
      return <Pressable key={id} accessibilityRole="radio" accessibilityLabel={label + '，' + detail}
        accessibilityState={{ selected }} onPress={choose}
        style={({ pressed }) => [s.row, { paddingHorizontal: 5, paddingVertical: 13, gap: 13,
          borderRadius: 14, backgroundColor: selected ? colors.selection : pressed ? colors.rail : undefined }]}>
        <Icon name={icon} size={22} color={color}/>
        <View style={[s.col, { gap: 2 }]}>
          <Text style={[s.text, { fontWeight: '600', color }]}>{label}</Text>
          <Text style={[s.muted, { color: colors.muted }]}>{detail}</Text>
        </View>
        <View style={{ width: 20 }}>{selected && <Icon name="checkmark" size={18} color={color}/>}</View>
      </Pressable>
    })}
  </>
}
