import { Pressable, Text } from 'react-native'
import type { Client } from './client'
import { colors } from './theme'
import { s } from './ui'

export function Acknowledgement({ client, id }: { client: Client, id?: string }) {
  if (!id) return null
  if (client.local.noted?.includes(id)) return <Text style={[s.caption,{alignSelf:'flex-end'}]}>✓ 已了解</Text>
  return <Pressable accessibilityRole="button" accessibilityHint="仅关闭这条提醒，保留原始记录和操作"
    onPress={event => { event.stopPropagation(); client.note(id) }} hitSlop={5}
    style={{ alignSelf:'flex-end', borderRadius:9, paddingHorizontal:12, paddingVertical:8, backgroundColor:colors.rail }}>
    <Text style={[s.caption,{color:colors.blue}]}>已了解</Text>
  </Pressable>
}
