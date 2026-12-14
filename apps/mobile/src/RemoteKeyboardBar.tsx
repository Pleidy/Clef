import { useState, useEffect } from 'react'
import { Alert, Pressable, ScrollView, Text, View } from 'react-native'
import { colors as c } from './theme'
import { Icon, s } from './ui'
import { SafeAreaView } from 'react-native-safe-area-context'
import { nativeRemote } from '../modules/clef-remote'

export function RemoteKeyboardBar() {
  const [mask, set] = useState(0)
  const mods = (value: number) => {
    set(value)
    void nativeRemote().mods(value)
  }
  const shortcuts = [
    ['esc', 'Esc'],
    ['tab', 'Tab'],
    ['left', '←'],
    ['up', '↑'],
    ['down', '↓'],
    ['right', '→'],
    ['space', '空格'],
    ['backspace', '⌫'],
    ['enter', '↵'],
    ...Array.from({ length: 12 }, (_, i) => ['f' + (i + 1), 'F' + (i + 1)]),
  ]
  useEffect(
    () => () => {
      void nativeRemote().mods(0)
    },
    [],
  )
  function button(title: string, action: () => void, active = false, modifier = false) {
    return (
      <Pressable
        key={title}
        accessibilityLabel={title}
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        onPress={action}
        style={({ pressed }) => [
          s.row,
          {
            backgroundColor: active ? c.blue : pressed ? c.active : c.surface,
            paddingHorizontal: 12,
            minWidth: 42,
            borderRadius: 10,
            minHeight: 37,
            justifyContent: 'center',
            gap: 6,
            opacity: pressed ? 0.65 : 1,
          },
        ]}
      >
        {title === '粘贴手机剪贴板' && <Icon name="doc.on.clipboard" size={15} />}
        <Text style={{ color: active ? c.surface : c.ink, fontSize: modifier ? 19 : 14, fontWeight: '500' }}>
          {title}
        </Text>
      </Pressable>
    )
  }
  function chord(key: string, flags: number) {
    void nativeRemote().chord(key, flags)
    mods(0)
  }
  const row = { gap: 6, paddingHorizontal: 9, alignItems: 'center' as const }
  const line = <View style={{ width: 1, height: 22, backgroundColor: c.line, marginHorizontal: 3 }} />
  return (
    <SafeAreaView
      edges={['left', 'right']}
      style={{ backgroundColor: c.rail, gap: 6, paddingVertical: 7, borderTopColor: c.line, borderTopWidth: 1 }}
    >
      <ScrollView
        horizontal
        keyboardShouldPersistTaps="always"
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={row}
      >
        {['⌘', '⇧', '⌥', '⌃'].map((title, i) =>
          button(title, () => mods(mask ^ (1 << i)), !!(mask & (1 << i)), true),
        )}
        {line}
        {button('粘贴手机剪贴板', () => {
          mods(0)
          void nativeRemote()
            .paste()
            .then((ok) => {
              if (!ok) Alert.alert('无法粘贴', '请解锁电脑，确认手机剪贴板包含 64 KiB 以内的文本。')
            })
        })}
        {['tab', 'c', 'v', 'z', 'a', 'space'].map((key) => button('⌘ ' + key.toUpperCase(), () => chord(key, 1)))}
      </ScrollView>
      <ScrollView
        horizontal
        keyboardShouldPersistTaps="always"
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={row}
      >
        {shortcuts.slice(0, 2).map(([key, title]) => button(title, () => chord(key, mask)))}
        {line}
        {shortcuts.slice(2, 6).map(([key, title]) => button(title, () => chord(key, mask)))}
        {line}
        {shortcuts.slice(6).map(([key, title]) => button(title, () => chord(key, mask)))}
      </ScrollView>
    </SafeAreaView>
  )
}
