import { Text, View } from 'react-native'
import type { SavedChat } from './tasks'
import { s } from './ui'

export function ChatPreview({chat}:{chat?:SavedChat}) {
  if(!chat?.lines.length)return null
  return <View style={{gap:14}}>
    <Text style={s.caption}>上次查看 · {new Date(chat.at).toLocaleString()} · 只读摘要</Text>
    {chat.lines.map(({user,answer},i)=><View key={i} style={{gap:12}}>
      {!!user && <View style={s.prompt}><Text selectable style={s.promptText}>{user}</Text></View>}
      {!!answer && <Text selectable style={s.text}>{answer}</Text>}
    </View>)}
  </View>
}
