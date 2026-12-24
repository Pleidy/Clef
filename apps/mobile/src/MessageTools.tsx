import { type ReactNode, useEffect, useState, useRef, useCallback } from 'react'
import { Pressable, Text, View, type GestureResponderEvent } from 'react-native'
import { requireNativeModule } from 'expo'
import { Sheet, anchorAt, MenuItem, type Anchor } from './Sheet'
import { colors } from './theme'
import { Icon, s, type SymbolName } from './ui'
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
    style={[s.row, { minWidth: 32, minHeight: 32, gap: 4 }]} onPress={() => copy(text)}>
    <Icon name={notice === '已复制' ? 'checkmark' : 'doc.on.doc'} size={15} color={colors.muted}/>
    {!!notice && <Text accessibilityLiveRegion="polite" style={s.caption}>{notice}</Text>}
  </Pressable>
}

export type MessageMenu = (text:string,event?:GestureResponderEvent)=>void

export function useMessageMenu(text:string,onMenu?:MessageMenu) {
  const [anchor,open]=useState<Anchor>()
  const [select,show]=useState(false)
  const {copy,notice}=useCopy()
  const current=useRef({text,onMenu})
  current.current={text,onMenu}
  const menu=useCallback((e?:GestureResponderEvent)=>{
    const {text,onMenu}=current.current
    if(onMenu)onMenu(text,e)
    else open(e?anchorAt(e):{x:24,y:120})
  },[])
  const panel=<>
    {anchor && <Sheet title="消息选项" anchor={select?undefined:anchor} full={select} close={()=>{open(undefined);show(false)}}>
      {select ? <Text selectable style={s.text}>{text}</Text> : <>
        <MenuItem icon="doc.on.doc" title="复制" onPress={()=>{open(undefined);void copy(text)}}/>
        <MenuItem icon="text.cursor" title="选择文字" onPress={()=>show(true)}/>
      </>}
    </Sheet>}
    {!!notice && <Text style={s.caption} accessibilityLiveRegion="polite">{notice}</Text>}
  </>
  return {menu,panel}
}

export function messageActions(menu?:(e?:GestureResponderEvent)=>void) {
  return menu ? {onLongPress:menu,accessibilityActions:[{name:'showMenu',label:'消息选项，复制或选择文字'}],
    onAccessibilityAction:()=>menu()} : {selectable:true}
}

export function ReplyFooter({text,onMenu}:{text:string,onMenu?:MessageMenu}) {
  const {menu,panel}=useMessageMenu(text,onMenu)
  return <View style={[s.row,{gap:12}]}>
    <Copy text={text} label="复制回复"/>
    <Pressable hitSlop={6} accessibilityLabel="更多消息选项" accessibilityRole="button" style={[s.circle,{width:32,height:32,backgroundColor:'transparent'}]} onPress={menu}>
      <Icon name="ellipsis" color={colors.muted} size={16}/>
    </Pressable>
    {panel}
  </View>
}

export function SteerLabel() {
  return <Text style={[s.caption,{alignSelf:'flex-end'}]}>插话</Text>
}

export function Prompt({ text, onMenu }: { text: string, onMenu?:MessageMenu }) {
  const {menu,panel}=useMessageMenu(text,onMenu)
  const [open, toggle] = useDisclosure()
  const [long, setLong] = useState(false)
  return <View style={s.prompt}>
    {panel}
    <Text {...messageActions(menu)} style={[s.promptText, { color: colors.promptInk }]} numberOfLines={long && !open ? 5 : undefined}
      onTextLayout={e => { if (!long && e.nativeEvent.lines.length > 5) setLong(true) }}>{promptText(text)}</Text>
    {long && <Pressable accessibilityRole="button" hitSlop={10} style={[s.row, { gap: 4, paddingTop: 4, opacity: 0.8 }]} onPress={toggle}>
      <Text style={[s.caption, { color: colors.promptInk }]}>{open ? '收起' : '展开全文'}</Text>
      <Icon name={open ? 'chevron.up' : 'chevron.down'} size={11} color={colors.promptInk}/>
    </Pressable>}
  </View>
}

function FileRow({ path, name, directory }: ReturnType<typeof fileLabels>[number]) {
  const [open, show] = useState(false)
  const { notice, copy } = useCopy()
  return <Pressable accessibilityRole="button" accessibilityHint="点按查看路径，长按复制完整路径"
    onPress={()=>show(!open)} onLongPress={() => copy(path)} style={{ paddingVertical: 8, minHeight:44, gap: 4 }}>
    <View style={[s.row, { gap: 7 }]}>
      <Icon name="doc" size={14} color={colors.muted}/>
      <Text numberOfLines={1} ellipsizeMode="middle" style={[s.mono, { maxWidth: '65%' }]}>{name}</Text>
      <Text numberOfLines={1} ellipsizeMode="head" style={[s.caption, { flex: 1, textAlign: 'right' }]}>{notice || directory}</Text>
    </View>
    {open && <Text selectable style={[s.mono, { fontSize: 13, color: colors.muted }]}>{path}</Text>}
  </Pressable>
}

export function Changes({ paths }: { paths: Set<string> }) {
  return <>
    <Text style={s.caption}>共 {paths.size} 个文件</Text>
    {fileLabels(paths).map(file => <FileRow key={file.path} {...file}/>)}
  </>
}

export function Turn({divider,spaced,children}:{divider?:string|false,spaced:boolean,children:ReactNode}) {
  return <View style={{gap:8,marginTop:spaced?12:0}}>
    {divider && <Text style={[s.caption,{alignSelf:'center'}]}>{divider}</Text>}
    {children}
  </View>
}

export function Entry({ name, label, text }: { name: SymbolName, label: string, text?: string }) {
  return <View style={[s.row, { gap: 8 }]}>
    <Icon name={name} size={14} color={name === 'exclamationmark.circle' ? colors.red : colors.muted}/>
    <Text selectable style={[s.caption, { flex: 1 }, name === 'exclamationmark.circle' && { color: colors.red }]}>
      {label}{text ? ' · ' + text : ''}
    </Text>
  </View>
}

export function Failure({ text,onMenu,reason }: { text?: string,onMenu?:MessageMenu,reason?:string }) {
  const [open, toggle] = useDisclosure()
  const long = text && (reason || text.length > 75 || text.includes('\n'))
  return <View style={{ gap: 8 }}>
    {!!reason && <Entry name="exclamationmark.circle" label={reason}/>}
    {!!text && (!reason || open) && <Text {...messageActions(onMenu && (e=>onMenu(text,e)))} style={s.text} numberOfLines={open || !long ? undefined : 2}>{text}</Text>}
    {!!long && <Pressable onPress={toggle} accessibilityRole="button" hitSlop={8} style={s.activityRow}><Text style={s.caption}>{open ? '收起' : '查看失败详情'}</Text></Pressable>}
  </View>
}
