import { useEffects } from './Motion'
import { useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, FlatList, Modal, Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { File } from 'expo-file-system'
import { requireNativeModule } from 'expo'
import { type DocumentContent, type Grid, type Sheet, columnName, readDocument, sizeLabel } from './documents'
import { Blocks } from './Markdown'
import { Copy } from './MessageTools'
import { parseMessage } from './reading'
import { colors } from './theme'
import { EmptyState, Icon, s } from './ui'

const TableLine = ({ row, widths, number, select }: {
  row: string[], widths: number[], number: number, select?: (address: string, text: string) => void
}) => <View style={{ flexDirection: 'row', borderBottomWidth: 0.5, borderColor: colors.line,
  backgroundColor: number ? colors.surface : colors.rail }}>
  {select && <Text style={[s.caption, { width: 40, textAlign: 'center', paddingVertical: 9, backgroundColor: colors.rail }]}>
    {number || ''}
  </Text>}
  {widths.map((width, i) => {
    const text = row[i] ?? ''
    const address = columnName(i) + number
    return <Pressable key={i} disabled={!select || !number} onPress={() => select?.(address, text)}
      style={{ width, paddingVertical: 8, paddingHorizontal: 9, borderColor: colors.line, borderLeftWidth: 0.5 }}
      accessibilityLabel={select && number ? address + ' ' + text : undefined}>
      <Text selectable={!select} numberOfLines={select ? 2 : undefined}
        style={{ fontSize: 14, lineHeight: 20, fontWeight: number ? '400' : '600', color: colors.ink,
          textAlign: select && !number ? 'center' : /^-?[\d,.]+%?$/.test(text) ? 'right' : 'left' }}>{text}</Text>
    </Pressable>
  })}
</View>

function SheetGrid({ sheet }: { sheet: Sheet }) {
  const [cell, select] = useState<{ address: string, text: string }>()
  const { width } = useWindowDimensions()
  const grid = useMemo(() => {
    try { return sheet.read() } catch { return null }
  }, [sheet])
  if (!grid || !grid.rows.length) return <EmptyState compact icon="tablecells"
    title={grid && !grid.clipped ? '空白工作表' : '此工作表请查看原件。'}/>
  return <View style={{ flex: 1 }}>
    {cell && <View style={[s.row, { paddingLeft: 15, gap: 6, minHeight: 44, borderTopWidth: 0.5, borderColor: colors.line }]}>
      <Text style={s.kicker}>{cell.address}</Text>
      <ScrollView style={{ flex: 1, maxHeight: 120 }}><Text selectable style={s.response}>{cell.text}</Text></ScrollView>
      {!!cell.text && <Copy text={cell.text} label="复制单元格"/>}
      <Pressable accessibilityLabel="关闭单元格" onPress={() => select(undefined)} style={s.tap}><Icon name="xmark" size={13}/></Pressable>
    </View>}
    <GridRows grid={grid} width={width} choose={select}/>
    {grid.clipped && <Text style={[s.caption, { paddingVertical: 6, textAlign: 'center' }]}>仅预览前 300 行、32 列，完整内容请查看原件</Text>}
  </View>
}

function GridRows({ grid, width, choose }: { grid: Grid, width: number, choose(cell: { address: string, text: string }): void }) {
  const widths = useMemo(() => {
    const columns = Math.max(1, ...grid.rows.map(row => row.length))
    return Array.from({ length: columns }, (_, i) => {
      const length = Math.max(...grid.rows.slice(0, 40).map(row => (row[i] ?? '').slice(0, 32).replace(/[^ -~]/g, 'aa').length))
      return Math.max((width - 40) / columns, Math.min(205, Math.max(88, length * 7 + 25)))
    })
  }, [grid, width])
  const select = (address: string, text: string) => choose({ address, text })
  return <ScrollView horizontal directionalLockEnabled contentContainerStyle={{ alignItems: 'stretch' }}>
    <View>
      <TableLine widths={widths} number={0} row={widths.map((_, i) => columnName(i))} select={select}/>
      <FlatList data={grid.rows} initialNumToRender={18} windowSize={5} keyExtractor={(_, i) => String(i)}
        renderItem={({ item, index }) => <TableLine row={item} widths={widths} number={index + 1} select={select}/>}/>
    </View>
  </ScrollView>
}

function Workbook({ sheets }: { sheets: Sheet[] }) {
  const [index, set] = useState(0)
  return <>
    <SheetGrid key={index} sheet={sheets[index]}/>
    <ScrollView horizontal style={{ flexGrow: 0, borderTopColor: colors.line, borderTopWidth: 0.5 }}
      contentContainerStyle={{ gap: 5, paddingHorizontal: 12, paddingVertical: 7 }}>
      {sheets.map((sheet, i) => <Pressable key={i} accessibilityRole="tab" accessibilityState={{ selected: i === index }}
        style={{ borderRadius: 10, paddingVertical: 9, paddingHorizontal: 14, backgroundColor: index === i ? colors.active : colors.surface }}
        onPress={() => set(i)}><Text style={index === i ? s.kicker : s.caption}>{sheet.name}</Text></Pressable>)}
    </ScrollView>
  </>
}

function Content({ doc }: { doc: DocumentContent }) {
  const tokens = useMemo(() => doc.kind === 'md' ? parseMessage(doc.text).filter(t => t.type !== 'space' && t.type !== 'def') : [], [doc])
  if (doc.kind === 'book') return <Workbook sheets={doc.sheets}/>
  if (doc.kind === 'word') return <FlatList contentContainerStyle={s.chatContent} data={doc.blocks}
    keyExtractor={(_, i) => String(i)} renderItem={({ item }) => {
      if ('table' in item) {
        const widths = Array.from({ length: item.table.reduce((n, row) => Math.max(n, row.length), 0) }, () => 150)
        return <ScrollView horizontal><View>{item.table.map((row, i) =>
          <TableLine key={i} row={row} widths={widths} number={i}/>)}</View></ScrollView>
      }
      return <Text selectable style={item.level ? [s.responseTitle, { fontSize: item.level === 1 ? 20 : 17, marginTop: 6 }] : s.response}>{item.text}</Text>
    }}/>
  if (doc.kind === 'txt') return <ScrollView contentContainerStyle={s.chatContent}><Text selectable style={s.response}>{doc.text}</Text></ScrollView>
  return <FlatList data={tokens} initialNumToRender={8} windowSize={5} keyExtractor={(_, i) => String(i)}
    contentContainerStyle={s.chatContent} renderItem={({ item }) => <Blocks tokens={[item]}/>}/>
}

export function DocumentViewer({ uri, name, size, close }: { uri: string, name: string, size: number, close(): void }) {
  const [doc, set] = useState<DocumentContent | null>()
  const [raw, toggle] = useState(false)
  const [error, report] = useState('')
  useEffect(() => {
    let active = true
    void new File(uri).bytes().then(bytes => {
      if (active) set(readDocument(name, bytes))
    }).catch(() => { if (active) set(null) })
    return () => { active = false }
  }, [uri, name])
  async function system(share: boolean) {
    try {
      report('')
      if (!await requireNativeModule('ClefPreview').open(uri, share)) throw Error()
    } catch { report('无法打开文件，请重新下载后再试。') }
  }
  const modeLabel = doc?.kind === 'md' ? raw ? '返回阅读模式' : '查看原文' : '查看原件'
  const {motion}=useEffects()
  return <Modal visible presentationStyle="fullScreen" animationType={motion?'slide':'fade'} onRequestClose={close}>
    <SafeAreaView style={s.root}>
      <View style={[s.top, { paddingHorizontal: 6, gap: 8 }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="关闭文件" onPress={close} style={s.tap}><Icon name="xmark" size={18}/></Pressable>
        <View style={{ flex: 1, alignItems: 'center' }}>
          <Text style={[s.text, { fontWeight: '600' }]} numberOfLines={1} ellipsizeMode="middle">{name}</Text>
          <Text style={s.caption}>{sizeLabel(size)} · {doc?.kind === 'book' ? '数据预览' : raw ? '原文' : '阅读模式'}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="分享文件" onPress={() => system(true)} style={s.tap}><Icon name="square.and.arrow.up" size={18}/></Pressable>
      </View>
      <View style={s.line}/>
      <View style={{ flex: 1, paddingTop: doc?.kind === 'book' ? 0 : 12 }}>
        {doc ? <Content key={String(raw)} doc={raw && doc.kind === 'md' ? { kind: 'txt', text: doc.text } : doc}/> : <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', padding: 25 }}>
          {doc === null ? <Text style={s.muted}>暂时无法排版此文件，请查看原件。</Text> : <ActivityIndicator/>}
        </View>}
      </View>
      {!!error && <Text style={[s.caption, { textAlign: 'center', color: colors.red }]}>{error}</Text>}
      <View style={s.line}/>
      <Pressable accessibilityRole="button" accessibilityLabel={modeLabel} style={[s.row, { justifyContent: 'center', minHeight: 45, gap: 6 }]} onPress={() => doc?.kind === 'md' ? toggle(!raw) : system(false)}>
        <Icon name="doc.text.magnifyingglass" size={16} color={colors.muted}/>
        <Text style={s.caption}>{modeLabel}</Text>
      </Pressable>
    </SafeAreaView>
  </Modal>
}
