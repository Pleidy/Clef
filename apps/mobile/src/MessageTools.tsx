import { useEffect, useState } from 'react'
import { Pressable, Text, View, type GestureResponderEvent } from 'react-native'
import { requireNativeModule } from 'expo'
import { colors } from './theme'
import { Icon, s } from './ui'
import { fileLabels, promptText } from './reading'
import { useDisclosure } from './Reader'

export function useCopy() {
  const [notice, set] = useState('')
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => set(''), 1500)
    return () => clearTimeout(timer)
  }, [notice])
  async function copy(text: string) {
    try { await requireNativeModule('ClefPreview').copyText(text); set('已复制') }
    catch { set('复制失败') }
  }
  return { notice, copy }
}

export function Copy({ text, label }: { text: string, label: string }) {
  const { notice, copy } = useCopy()
  return <Pressable accessibilityRole="button" accessibilityLabel={label} hitSlop={6}
    style={[s.row, { minWidth: 26, minHeight: 30, gap: 4 }]} onPress={() => copy(text)}>
    <Icon name={notice === '已复制' ? 'checkmark' : 'doc.on.doc'} size={15} color={colors.muted}/>
    {!!notice && <Text accessibilityLiveRegion="polite" style={s.caption}>{notice}</Text>}
  </Pressable>
}

export function Prompt({ text, onMenu }: { text: string, onMenu?:(e?:GestureResponderEvent)=>void }) {
  const [open, toggle] = useDisclosure()
  const [long, setLong] = useState(false)
  return <View style={s.prompt}>
    <Text selectable={!onMenu} onLongPress={onMenu} accessibilityActions={onMenu ? [{name:'showMenu',label:'消息选项'}] : undefined}
      onAccessibilityAction={onMenu ? ()=>onMenu() : undefined} style={[s.promptText, { color: colors.promptInk }]} numberOfLines={long && !open ? 5 : undefined}
      onTextLayout={e => { if (!long && e.nativeEvent.lines.length > 5) setLong(true) }}>{promptText(text)}</Text>
    {long && <Pressable accessibilityRole="button" style={[s.row, { gap: 4, paddingTop: 6, opacity: 0.8 }]} onPress={toggle}>
      <Text style={[s.caption, { color: colors.promptInk }]}>{open ? '收起' : '展开全文'}</Text>
      <Icon name={open ? 'chevron.up' : 'chevron.down'} size={11} color={colors.promptInk}/>
    </Pressable>}
  </View>
}

function FileRow({ path, name, directory }: ReturnType<typeof fileLabels>[number]) {
  const [open, toggle] = useDisclosure()
  const { notice, copy } = useCopy()
  return <Pressable accessibilityRole="button" accessibilityHint="点按查看路径，长按复制完整路径"
    onPress={toggle} onLongPress={() => copy(path)} style={{ paddingVertical: 7, gap: 4 }}>
    <View style={[s.row, { gap: 7 }]}>
      <Icon name="doc" size={14} color={colors.muted}/>
      <Text numberOfLines={1} ellipsizeMode="middle" style={[s.mono, { maxWidth: '65%' }]}>{name}</Text>
      <Text numberOfLines={1} ellipsizeMode="head" style={[s.caption, { flex: 1, textAlign: 'right' }]}>{notice || directory}</Text>
    </View>
    {open && <Text selectable style={[s.mono, { fontSize: 12, color: colors.muted }]}>{path}</Text>}
  </Pressable>
}

export function Changes({ paths }: { paths: Set<string> }) {
  const [open, toggle] = useDisclosure()
  return <View>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} style={[s.activityRow, { minHeight: 34 }]} onPress={toggle}>
      <Icon name="doc.on.doc" size={14} color={colors.muted}/>
      <Text style={s.muted}>变更了 {paths.size} 个文件</Text>
      <Icon name={open ? 'chevron.down' : 'chevron.right'} size={11} color={colors.muted}/>
    </Pressable>
    {open && <View style={{ marginTop: 4, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 4, backgroundColor: colors.rail }}>
      {fileLabels(paths).map(file => <FileRow key={file.path} {...file}/>)}
    </View>}
  </View>
}
