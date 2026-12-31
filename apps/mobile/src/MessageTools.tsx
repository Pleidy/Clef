import { Avatar } from './Avatar'
import { type ReactNode, useContext, useEffect, useState, useRef, useCallback } from 'react'
import { Pressable, Text, View, type GestureResponderEvent } from 'react-native'
import { requireNativeModule } from 'expo'
import { Sheet, anchorAt } from './Sheet'
import { MessageActions } from './ChatMenus'
import { colors, sizes } from './theme'
import { Icon, s, type SymbolName } from './ui'
import { promptText } from './reading'
import { fileSections, type BubbleFrame, type MessageAnchor } from './layout'
import { ReadingBars, useDisclosure, useReadingModal } from './Reader'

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
    style={[s.row, { minWidth: 44, minHeight: 44, gap: 4 }]} onPress={() => copy(text)}>
    <Icon name={notice === '已复制' ? 'checkmark' : 'doc.on.doc'} size={15} color={colors.muted}/>
    {!!notice && <Text accessibilityLiveRegion="polite" style={s.caption}>{notice}</Text>}
  </Pressable>
}

export type MessageMenu = (text:string,event?:GestureResponderEvent,bubble?:BubbleFrame)=>void

function TextMenu({text,anchor,close,copy}:{text:string,anchor:MessageAnchor,close():void,copy():void}) {
  const [select,show]=useState(false)
  const bars=useContext(ReadingBars)
  useReadingModal(true)
  return <Sheet title="消息选项" anchor={select?undefined:{...anchor,bars}} full={select} close={close}>
    {select ? <Text selectable style={s.text}>{text}</Text> :
      <MessageActions copy={()=>{close();copy()}} select={()=>show(true)}/>}
  </Sheet>
}

export function useMessageMenu(text:string,onMenu?:MessageMenu) {
  const [anchor,open]=useState<MessageAnchor>()
  const {copy,notice}=useCopy()
  const current=useRef({text,onMenu})
  current.current={text,onMenu}
  const menu=useCallback((e?:GestureResponderEvent,bubble?:BubbleFrame)=>{
    const {text,onMenu}=current.current
    if(onMenu)onMenu(text,e,bubble)
    else open({message:e?anchorAt(e):{x:24,y:120},bubble})
  },[])
  const panel=<>
    {anchor && <TextMenu text={text} anchor={anchor} close={()=>open(undefined)} copy={()=>copy(text)}/>}
    {!!notice && <Text style={s.caption} accessibilityLiveRegion="polite">{notice}</Text>}
  </>
  return {menu,panel}
}

export function messageActions(menu?:(e?:GestureResponderEvent)=>void) {
  return menu ? {onLongPress:menu,accessibilityActions:[{name:'showMenu',label:'消息选项，复制或选择文字'}],
    onAccessibilityAction:()=>menu()} : {selectable:true}
}

export function ReplyFooter({text,onMenu,children}:{text:string,onMenu?:MessageMenu,children?:ReactNode}) {
  const {menu,panel}=useMessageMenu(text,onMenu)
  return <View style={[s.row,{gap:2}]}>
    <Copy text={text} label="复制回复"/>
    <Pressable hitSlop={6} accessibilityLabel="更多消息选项" accessibilityRole="button" style={s.tap} onPress={menu}>
      <Icon name="ellipsis" color={colors.muted} size={16}/>
    </Pressable>
    {children}
    {panel}
  </View>
}

export function SteerLabel() {
  return <Text style={[s.caption,{alignSelf:'flex-end',marginRight:50}]}>插话</Text>
}

export function fileIcon(path:string):SymbolName {
  if (/\.(mp4|mov|avi|mkv|m4v|webm)$/i.test(path)) return 'video'
  if (/\.(xlsx?|csv|numbers)$/i.test(path)) return 'tablecells'
  if (/\.(jpe?g|png|gif|webp|heic)$/i.test(path)) return 'photo'
  if (/\.(zip|gz|tar|7z)$/i.test(path)) return 'archivebox'
  if (/\.(mp3|wav|m4a)$/i.test(path)) return 'waveform'
  return 'doc.text'
}

export function LocalFile({path,menu,input}:{path:string,menu?():void,input?:boolean}) {
  const [open,toggle]=useDisclosure()
  const {notice,copy}=useCopy()
  return <Pressable accessibilityRole="button" accessibilityState={{expanded:open}}
    accessibilityHint="点按查看路径，长按复制完整路径"
    accessibilityActions={[{name:'copy',label:'复制路径'},{name:'menu',label:'原文选项'}]}
    onAccessibilityAction={e=>e.nativeEvent.actionName==='copy'?copy(path):menu?.()}
    onPress={toggle} onLongPress={()=>copy(path)}
    style={[s.file,{alignSelf:input?'flex-end':'flex-start',maxWidth:sizes.bubble}]}>
    <View style={s.row}>
      <Icon name={fileIcon(path)} size={17} color={colors.soft}/>
      <View style={{flexShrink:1}}>
        <Text style={s.fileName} numberOfLines={2} ellipsizeMode="middle">{path.split('/').at(-1)}</Text>
        <Text style={s.caption} accessibilityLiveRegion="polite">{notice || '电脑本地文件 · 查看路径'}</Text>
      </View>
      <Icon name={open?'chevron.down':'chevron.right'} size={12} color={colors.muted}/>
    </View>
    {open && <View><Text selectable style={s.mono}>{path}</Text>
      {menu && <Pressable style={s.tap} accessibilityRole="button" onPress={menu}><Text style={s.kicker}>原文选项</Text></Pressable>}
    </View>}
  </Pressable>
}

export function Prompt({ text, onMenu }: { text: string, onMenu?:MessageMenu }) {
  const {menu,panel}=useMessageMenu(text,onMenu)
  return <View style={[s.row,{alignItems:'flex-start',justifyContent:'flex-end',gap:10}]}>
    <View style={{flexShrink:1,gap:6}}>{panel}{fileSections(text).map(({path,text},i)=>path ? <LocalFile key={i} path={path} input menu={menu}/> :
    <Bubble key={i} text={text} menu={menu}/>)}</View><Avatar user/></View>
}
function Bubble({text,menu}:{text:string,menu:ReturnType<typeof useMessageMenu>['menu']}) {
  const [open, toggle] = useDisclosure()
  const [long, setLong] = useState(false)
  const bubble=useRef<React.ComponentRef<typeof View>>(null)
  function showMenu(e?:GestureResponderEvent) {
    const frame=bubble.current?.getBoundingClientRect()
    if (!frame?.width || !frame.height) return menu(e)
    const {x,y,width,height}=frame
    menu(e,{x,y,width,height})
  }
  return <View ref={bubble} collapsable={false} style={s.prompt}>
    <View style={[s.tail,{right:-3.5,backgroundColor:colors.promptBackground}]}/>
    <Text {...messageActions(showMenu)} style={s.promptText} numberOfLines={long && !open ? 10 : undefined}
      onTextLayout={e => { if (!long && e.nativeEvent.lines.length > 10) setLong(true) }}>{promptText(text)}</Text>
    {long && <Pressable accessibilityRole="button" hitSlop={10} style={[s.row, { gap: 4, paddingTop: 4 }]} onPress={toggle}>
      <Text style={[s.caption, { color: colors.promptInk }]}>{open ? '收起' : '展开全文'}</Text>
      <Icon name={open ? 'chevron.up' : 'chevron.down'} size={11} color={colors.promptInk}/>
    </Pressable>}
  </View>
}

export function Turn({divider,spaced,children}:{divider?:string|false,spaced:boolean,children:ReactNode}) {
  return <View style={{gap:8,marginTop:spaced?12:0}}>
    {divider && <Text style={s.time}>{divider}</Text>}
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

export function Failure({ text,onMenu,reason,children }: { text?: string,onMenu?:MessageMenu,reason?:string,children?:ReactNode }) {
  const [open, toggle] = useDisclosure()
  const long = text && (reason || text.length > 75 || text.includes('\n'))
  return <View style={{ gap: 8 }}>
    {!!reason && <Text selectable style={s.response}>{reason}</Text>}
    {!!text && (!reason || open) && <Text {...messageActions(onMenu && (e=>onMenu(text,e)))} style={s.response} numberOfLines={open || !long ? undefined : 2}>{text}</Text>}
    {(!!long || !!children) && <View style={s.row}>
      {!!long && <Pressable onPress={toggle} accessibilityRole="button" accessibilityState={{expanded:open}} hitSlop={8} style={s.activityRow}>
        <Text style={s.caption}>{open ? '收起' : '查看失败详情'}</Text>
      </Pressable>}
      {!!children && <View style={{marginLeft:'auto'}}>{children}</View>}
    </View>}
  </View>
}
