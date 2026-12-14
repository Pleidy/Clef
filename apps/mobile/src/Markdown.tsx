import { memo, useMemo, useState, type ReactNode } from 'react'
import { DynamicColorIOS, Linking, Modal, Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import type { MarkedToken, Token, Tokens } from 'marked'
import Prism from 'prismjs'
import 'prismjs/components/prism-typescript.js'
import 'prismjs/components/prism-jsx.js'
import 'prismjs/components/prism-tsx.js'
import 'prismjs/components/prism-json.js'
import 'prismjs/components/prism-python.js'
import 'prismjs/components/prism-bash.js'
import 'prismjs/components/prism-swift.js'
import 'prismjs/components/prism-sql.js'
import 'prismjs/components/prism-diff.js'
import { parseMessage, tableWidths } from './reading'
import { Copy } from './MessageTools'
import { useDisclosure } from './Reader'
import { colors } from './theme'
import { Icon, s, type SymbolName } from './ui'

const blue = DynamicColorIOS({ light: '#245eaa', dark: '#90bfff' })
const purple = DynamicColorIOS({ light: '#8048a6', dark: '#ce9bff' })
const green = DynamicColorIOS({ light: '#147056', dark: '#87ddae' })
const syntax = new Map([
  ['string', green], ['inserted', green], ['keyword', purple], ['boolean', purple],
  ['number', purple], ['function', blue], ['class-name', blue], ['property', blue],
  ['comment', colors.muted], ['deleted', colors.red],
])

function paint(value: Prism.TokenStream, key = 0): ReactNode {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(paint)
  return <Text key={key} style={{ color: syntax.get(value.type) }}>{paint(value.content)}</Text>
}

const Highlight = memo(function Highlight({ name, text }: { name: string, text: string }) {
  const lang = ['sh', 'shell', 'zsh'].includes(name) ? 'bash' : name
  const grammar = Object.hasOwn(Prism.languages, lang) && Prism.languages[lang]
  if (grammar && typeof grammar === 'object' && text.length <= 12000) {
    try { return paint(Prism.tokenize(text, grammar)) } catch { /* Plain text remains readable. */ }
  }
  return text
})

function Tool({ label, name, press }: { label: string, name: SymbolName, press(): void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} style={[s.tap, { minHeight: 36, minWidth: 36 }]} onPress={press}>
    <Icon name={name} size={15} color={colors.muted}/>
  </Pressable>
}

function Expandable({ title, tools, body, note }: {
  title: string, tools?: ReactNode, body(full: boolean): ReactNode, note?: ReactNode
}) {
  const [full, show] = useState(false)
  return <>
    <View style={{ borderRadius: 12, borderWidth: 1, borderColor: colors.line, overflow: 'hidden' }}>
      <View style={[s.row, { gap: 4, paddingLeft: 12, paddingRight: 4, backgroundColor: colors.rail }]}>
        <Text numberOfLines={1} style={[s.caption, { flex: 1, fontWeight: '500' }]}>{title}</Text>{tools}
        <Tool name="arrow.up.left.and.arrow.down.right" label="全屏查看" press={() => show(true)}/>
      </View>
      {body(false)}
      {note}
    </View>
    {full && <Modal presentationStyle="fullScreen" animationType="slide" onRequestClose={() => show(false)}>
      <SafeAreaView style={s.root}>
        <View style={[s.top, { gap: 8, paddingRight: 10 }]}>
          <Text numberOfLines={1} style={[s.title, { flex: 1 }]}>{title}</Text>{tools}
          <Tool name="xmark" label="关闭全屏" press={() => show(false)}/>
        </View>
        <ScrollView contentContainerStyle={{ paddingBottom: 24 }}>{body(true)}</ScrollView>
      </SafeAreaView>
    </Modal>}
  </>
}

function Fold({ open, toggle, label }: { open: boolean, toggle(): void, label: string }) {
  return <Pressable onPress={toggle} accessibilityRole="button" style={[s.row, { justifyContent: 'center',
    minHeight: 36, borderTopWidth: 0.5, borderColor: colors.line, gap: 6 }]}>
    <Text style={s.caption}>{open ? '收起' : label}</Text><Icon name={open ? 'chevron.up' : 'chevron.down'} size={11} color={colors.muted}/>
  </Pressable>
}

function Code({ block }: { block: Tokens.Code }) {
  const name = block.lang?.split(/\s/)[0].toLowerCase() || ''
  const [open, toggle] = useDisclosure()
  const [wrap, change] = useDisclosure()
  const lines = block.text.split('\n')
  const long = lines.length > 12
  return <Expandable title={name || '代码'} tools={<>
    <Tool name={wrap ? 'arrow.left.and.right' : 'return'} label={wrap ? '关闭换行' : '自动换行'} press={change}/>
    <Copy text={block.text} label="复制代码"/>
  </>} note={long && <Fold open={open} toggle={toggle} label={'展开全部 ' + lines.length + ' 行'}/>}
    body={full => {
      const text = full || open || !long ? block.text : lines.slice(0, 10).join('\n')
      const content = <Text selectable style={[s.mono, { padding: 12 }]}><Highlight name={name} text={text}/></Text>
      return wrap ? content : <ScrollView horizontal directionalLockEnabled>{content}</ScrollView>
    }}/>
}

function inline(tokens: Token[], depth = 0): ReactNode {
  return (tokens as MarkedToken[]).map((t, i) => {
    if (depth > 16) return t.raw
    const nested = () => 'tokens' in t && t.tokens ? inline(t.tokens, depth + 1) : t.raw
    switch (t.type) {
      case 'strong': return <Text key={i} style={{ fontWeight: '600' }}>{nested()}</Text>
      case 'em': return <Text key={i} style={{ fontStyle: 'italic' }}>{nested()}</Text>
      case 'del': return <Text key={i} style={{ textDecorationLine: 'line-through' }}>{nested()}</Text>
      case 'br': return '\n'
      case 'html': return /^<br\s*\/?>$/i.test(t.raw) ? '\n' : t.raw
      case 'codespan': return <Text key={i} style={{ fontFamily: 'Menlo', fontSize: 13, backgroundColor: colors.rail }}>{t.text}</Text>
      case 'link':
      case 'image': {
        const label = t.text ? nested() : t.type === 'image' ? '图片' : t.href
        if (!/^https?:\/\//i.test(t.href)) return <Text key={i}>{label}</Text>
        return <Text key={i} accessibilityRole="link" style={{ color: blue, textDecorationLine: 'underline' }}
          onPress={() => void Linking.openURL(t.href).catch(() => {})}>{label}</Text>
      }
      case 'paragraph': return nested()
      case 'escape': return t.text
      case 'text': return t.tokens ? nested() : t.text
      case 'checkbox': return t.checked ? '☑ ' : '☐ '
      default: return t.raw
    }
  })
}

function Table({ table }: { table: Tokens.Table }) {
  const [open, toggle] = useDisclosure()
  const { width } = useWindowDimensions()
  const [measured, measure] = useState(0)
  const n = table.rows.length
  const dense = table.rows.some(row => row.some(cell => cell.text.length > 50 || /<br/i.test(cell.text)))
  const long = n > 6 || dense
  return <View onLayout={e => measure(e.nativeEvent.layout.width)}>
    <Expandable title={table.header.length + ' 列 · ' + n + ' 行'} tools={<Copy text={table.raw.trim()} label="复制表格"/>}
      note={long && <Fold open={open} toggle={toggle} label={dense ? '展开完整表格' : '展开全部 ' + n + ' 行'}/>}
      body={full => {
        const widths = tableWidths(table, full ? width : (measured || width - 36) - 2)
        const rows = [table.header, ...(long && !full && !open ? table.rows.slice(0, 5) : table.rows)]
        return <ScrollView horizontal directionalLockEnabled>
          <View>{rows.map((row, r) => <View key={r} style={{ flexDirection: 'row', borderTopWidth: 0.5,
            borderColor: colors.line, backgroundColor: r ? colors.surface : colors.rail }}>
            {row.map((cell, i) => <View key={i} style={{ width: widths[i], borderLeftWidth: i ? 0.5 : 0,
              borderColor: colors.line, paddingHorizontal: 10, paddingVertical: 8 }}>
              <Text selectable numberOfLines={r && dense && !open && !full ? 3 : undefined}
                style={{ color: colors.ink, fontSize: 14, lineHeight: 21,
                textAlign: cell.align ?? 'left', fontWeight: r ? '400' : '600' }}>{inline(cell.tokens)}</Text>
            </View>)}
          </View>)}</View>
        </ScrollView>
      }}/>
  </View>
}

export function Blocks({ tokens, depth = 0 }: { tokens: Token[], depth?: number }) {
  if (depth > 10) return <Text selectable style={s.response}>{tokens.map(t => t.raw).join('')}</Text>
  return <View style={{ gap: depth ? 5 : 11 }}>
    {(tokens as MarkedToken[]).map((t, i) => {
      switch (t.type) {
        case 'space': case 'def': case 'checkbox': return null
        case 'hr': return <View key={i} style={[s.line, { marginVertical: 3 }]}/>
        case 'heading': return <Text selectable accessibilityRole="header" key={i}
          style={[s.responseTitle, { marginTop: i ? 7 : 0, fontSize: t.depth === 1 ? 20 : t.depth === 2 ? 18 : 16,
            lineHeight: t.depth === 1 ? 28 : 25 }]}>{inline(t.tokens)}</Text>
        case 'code': return <Code key={i} block={t}/>
        case 'table': return <Table key={i} table={t}/>
        case 'blockquote': return <View key={i} style={{ borderLeftWidth: 3, borderColor: colors.line, paddingLeft: 12 }}>
          <Blocks tokens={t.tokens} depth={depth + 1}/>
        </View>
        case 'list': return <View key={i} style={{ gap: t.loose ? 9 : 5 }}>
          {t.items.map((item, j) => <View key={j} style={{ flexDirection: 'row', gap: 6 }}>
            <Text style={[s.response, { color: colors.muted, minWidth: 14, textAlign: 'center' }]}>
              {item.task ? item.checked ? '☑' : '☐' : t.ordered ? Number(t.start) + j + '.' : depth ? '◦' : '•'}
            </Text>
            <View style={{ flex: 1 }}><Blocks tokens={item.tokens} depth={depth + 1}/></View>
          </View>)}
        </View>
        default: return <Text key={i} selectable style={s.response}>{inline([t])}</Text>
      }
    })}
  </View>
}

export const Response = memo(function Response({ text }: { text: string }) {
  const tokens = useMemo(() => parseMessage(text), [text])
  return <Blocks tokens={tokens}/>
})
