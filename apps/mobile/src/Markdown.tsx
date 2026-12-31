import { createContext, useContext, memo, useMemo, useState, type ReactNode } from 'react'
import { Linking, Modal, Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import type { MarkedToken, Token, Tokens } from 'marked'
import { CodeLines } from './Syntax'
import { AnswerAssets, BodyImage, FileLinks, FileText, MessageLink } from './FileLinks'
import { fileTarget, inlinePath, messageParts, messageLink, parseMessage, tableWidths } from './reading'
import { fileSections } from './layout'
import { ReadingFont, ExpandReply, LocalFile, Copy, useMessageMenu, messageActions, type MessageMenu } from './MessageTools'
import { useDisclosure } from './Reader'
import { colors } from './theme'
import { Icon, s, type SymbolName } from './ui'

const {rail:codeBackground,blue,purple,green}=colors
function Tool({ label, name, press }: { label: string, name: SymbolName, press(): void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} style={[s.tap, { minHeight: 44, minWidth: 44 }]} onPress={press}>
    <Icon name={name} size={15} color={colors.muted}/>
  </Pressable>
}

function Expandable({ title, tools, body, note }: {
  title: string, tools?: ReactNode, body(full: boolean): ReactNode, note?: ReactNode
}) {
  const [full, show] = useState(false)
  return <>
    <View style={s.block}>
      <View style={[s.row, { gap: 4, paddingLeft: 12, paddingRight: 4, backgroundColor: colors.rail }]}>
        <Text numberOfLines={1} style={[s.caption, { flex: 1, fontWeight: '500' }]}>{title}</Text>{tools}
        <Tool name="arrow.up.left.and.arrow.down.right" label="全屏查看" press={() => show(true)}/>
      </View>
      {body(false)}
      {note}
    </View>
    {full && <Modal presentationStyle="fullScreen" animationType="none" onRequestClose={() => show(false)}>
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
    minHeight: 44, borderTopWidth: 0.5, borderColor: colors.line, gap: 6 }]}>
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
      const content = <CodeLines name={name} text={text} wrap={wrap}/>
      return wrap ? content : <ScrollView horizontal directionalLockEnabled>{content}</ScrollView>
    }}/>
}

type Link = (session: string, turn?: string) => void
function inline(tokens: Token[], onLink?: Link, depth = 0): ReactNode {
  return (tokens as MarkedToken[]).map((t, i) => {
    if (depth > 16) return t.raw
    const nested = () => 'tokens' in t && t.tokens ? inline(t.tokens, onLink, depth + 1) : t.raw
    switch (t.type) {
      case 'strong': return <Text key={i} style={{ fontWeight: '600' }}>{nested()}</Text>
      case 'em': return <Text key={i} style={{ fontStyle: 'italic' }}>{nested()}</Text>
      case 'del': return <Text key={i} style={{ textDecorationLine: 'line-through' }}>{nested()}</Text>
      case 'br': return '\n'
      case 'html': return /^<br\s*\/?>$/i.test(t.raw) ? '\n' : t.raw
      case 'codespan': return <Text key={i} style={{ fontFamily: 'Menlo', fontSize: 13, backgroundColor: codeBackground, borderRadius: 4, paddingHorizontal: 3 }}> <FileText href={t.text}>{t.text}</FileText> </Text>
      case 'link':
      case 'image': {
        const label = t.text ? nested() : t.href.split(/[?#]/)[0].split('/').at(-1) || t.href
        const link = messageLink(t.href)
        const target=fileTarget(t.href)
        if (target) return <FileText explicit key={i} href={t.href}>{t.text ? label : target.path.split('/').at(-1)}</FileText>
        if (link?.session && onLink) return <MessageLink key={i} path={t.href}
          press={() => onLink(link.session,link.turn)}>{label}</MessageLink>
        if (!/^https?:\/\//i.test(t.href)) return <Text key={i}>{label}</Text>
        return <MessageLink key={i} path={t.href} press={()=>void Linking.openURL(t.href).catch(()=>{})}>{label}</MessageLink>
      }
      case 'paragraph': return nested()
      case 'escape': return t.text
      case 'text': {
        if(t.tokens)return nested()
        const parts:ReactNode[]=[]
        let start=0
        for(const hit of t.text.matchAll(inlinePath)){
          parts.push(t.text.slice(start,hit.index),<FileText key={hit.index} href={hit[0]}>{hit[0]}</FileText>)
          start=hit.index+hit[0].length
        }
        return [...parts,t.text.slice(start)]
      }
      case 'checkbox': return t.checked ? '☑ ' : '☐ '
      default: return t.raw
    }
  })
}

function Table({ table, onLink }: { table: Tokens.Table; onLink?: Link }) {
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
            borderColor: colors.line, backgroundColor: r?colors.surface:colors.rail }}>
            {row.map((cell, i) => <View key={i} style={{ width: widths[i], borderLeftWidth: 0,
              borderColor: colors.line, paddingHorizontal: 10, paddingVertical: 8 }}>
              <Text selectable numberOfLines={r && dense && !open && !full ? 3 : undefined}
                style={[s.table,{
                textAlign: cell.align ?? 'left', fontWeight: r ? '400' : '600' }]}>{inline(cell.tokens, onLink)}</Text>
            </View>)}
          </View>)}</View>
        </ScrollView>
      }}/>
  </View>
}

const MessageActions = createContext<ReturnType<typeof useMessageMenu>['menu'] | undefined>(undefined)
export function Blocks({ tokens, depth = 0, onLink }: { tokens: Token[], depth?: number, onLink?: Link }) {
  const fontSize=useContext(ReadingFont)
  const body=fontSize?[s.response,{fontSize,lineHeight:Math.round(fontSize*1.65)}]:s.response
  const actions={...messageActions(useContext(MessageActions)),onPress:useContext(ExpandReply)}
  if (depth > 10) return <Text {...actions} style={body}>{tokens.map(t => t.raw).join('')}</Text>
  return <View style={{ gap: depth ? 4 : 16 }}>
    {(tokens as MarkedToken[]).map((t, i) => {
      switch (t.type) {
        case 'space': case 'def': case 'checkbox': return null
        case 'hr': return <View key={i} style={[s.line, { marginVertical: 4 }]}/>
        case 'heading': return <Text {...actions} accessibilityRole="header" key={i}
          style={[s.responseTitle,t.depth===1?s.h1:t.depth===2?s.h2:undefined,fontSize!=null && {fontSize:fontSize+(t.depth===1?6:3),lineHeight:fontSize+14},{marginTop:i?4:0,marginBottom:-8}]}>{inline(t.tokens, onLink)}</Text>
        case 'paragraph':
        case 'text': {
          const parts:ReactNode[]=[]
          let line:Token[]=[]
          const flush=()=>{
            if(line.length)parts.push(<Text key={parts.length} {...actions} style={body}>{inline(line,onLink)}</Text>)
            line=[]
          }
          for(const token of t.tokens??[t]){
            const target=token.type==='image' && fileTarget(token.href)
            if(!target){line.push(token);continue}
            flush()
            parts.push(<BodyImage key={parts.length} path={target.path}/>)
          }
          flush()
          return <View key={i} style={{gap:8}}>{parts}</View>
        }
        case 'code': return <Code key={i} block={t}/>
        case 'table': return <Table key={i} table={t} onLink={onLink}/>
        case 'blockquote': {
          const alert = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\n|$)/i.exec(t.text)
          const name = alert?.[1].toUpperCase()
          const tint = name ? ({ NOTE: blue, TIP: green, IMPORTANT: purple, WARNING: colors.amber, CAUTION: colors.red })[name] : colors.muted
          return <View key={i} style={{ borderLeftWidth: 3, borderColor: tint, padding: 12, gap: 4,
            borderRadius: 9, backgroundColor: colors.rail }}>
            {name && <Text style={[s.kicker, { color: tint }]}>{name}</Text>}
            <Blocks tokens={alert ? parseMessage(t.text.slice(alert[0].length)) : t.tokens} depth={depth + 1} onLink={onLink}/>
          </View>
        }
        case 'list': return <View key={i} style={{ gap: 4 }}>
          {t.items.map((item, j) => <View key={j} style={{ flexDirection: 'row', gap: 8 }}>
            <Text style={[body, { color: colors.muted, minWidth: 14, textAlign: 'center' }]}>
              {item.task ? item.checked ? '☑' : '☐' : t.ordered ? Number(t.start) + j + '.' : depth ? '◦' : '•'}
            </Text>
            <View style={{ flex: 1, minWidth: 0 }}><Blocks tokens={item.tokens} depth={depth + 1} onLink={onLink}/></View>
          </View>)}
        </View>
        default: return <Text key={i} {...actions} style={body}>{inline([t], onLink)}</Text>
      }
    })}
  </View>
}

const Part = memo(function Part({ text, onLink }: { text: string; onLink?: Link }) {
  const tokens = useMemo(() => parseMessage(text), [text])
  return <FileLinks text={text}><Blocks tokens={tokens} onLink={onLink}/></FileLinks>
})
export const Response = memo(function Response({text,onLink,onMenu,activity}:{
  text:string,onLink?:Link,onMenu?:MessageMenu,activity?:import('@clef/contracts').PhoneActivity
}){
  const {menu,panel}=useMessageMenu(text,onMenu)
  return <MessageActions.Provider value={menu}>
    <AnswerAssets.Provider value={activity}>
      <View style={{gap:16}}>{fileSections(text).map((part,i)=>part.path ? <LocalFile key={i} path={part.path} menu={menu}/> :
        <View key={i} style={{gap:16}}>{messageParts(part.text).map((body,index)=><Part key={index} text={body} onLink={onLink}/>)}</View>)}</View>
      {panel}
    </AnswerAssets.Provider>
  </MessageActions.Provider>
})
