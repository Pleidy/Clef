import { addBookmark, type Source } from './bookmarks'
import { haptic } from './haptic'
import { exceedsLines, timeDivider } from './conversation'
import { Avatar } from './Avatar'
import { createContext, type Ref, type ReactNode, useContext, useEffect, useState, useRef, useCallback } from 'react'
import { Modal, ScrollView, Pressable, Text, View, useColorScheme, useWindowDimensions, type GestureResponderEvent } from 'react-native'
import { requireNativeModule } from 'expo'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { Sheet, anchorAt } from './Sheet'
import { MessageActions } from './ChatMenus'
import { colors, dark, light, sizes } from './theme'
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
  return { notice, copy, notify:set }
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

export const BookmarkSource=createContext<Source>({sourceKind:'external'})

function TextMenu({text,anchor,close,copy,notify}:{notify(value:string):void,text:string,anchor:MessageAnchor,close():void,copy():void}) {
  const [select,show]=useState(false)
  const source=useContext(BookmarkSource)
  const bars=useContext(ReadingBars)
  useReadingModal(true)
  return <Sheet title="消息选项" anchor={select?undefined:{...anchor,bars}} full={select} close={close}>
    {select ? <Text selectable style={s.text}>{text}</Text> :
      <MessageActions copy={()=>{close();copy()}} select={()=>show(true)} bookmark={()=>{
        addBookmark(text,source);haptic('success');close();notify('已收藏')
      }}/>}
  </Sheet>
}

export function useMessageMenu(text:string,onMenu?:MessageMenu) {
  const [anchor,open]=useState<MessageAnchor>()
  const {copy,notice,notify}=useCopy()
  const current=useRef({text,onMenu})
  current.current={text,onMenu}
  const menu=useCallback((e?:GestureResponderEvent,bubble?:BubbleFrame)=>{
    haptic('light')
    const {text,onMenu}=current.current
    if(onMenu)onMenu(text,e,bubble)
    else open({message:e?anchorAt(e):{x:24,y:120},bubble})
  },[])
  const panel=<>
    {anchor && <TextMenu notify={notify} text={text} anchor={anchor} close={()=>open(undefined)} copy={()=>copy(text)}/>}
    {!!notice && <Text style={s.caption} accessibilityLiveRegion="polite">{notice}</Text>}
  </>
  return {menu,panel}
}

export function messageActions(menu?:(e?:GestureResponderEvent)=>void) {
  return menu ? {onLongPress:menu,accessibilityActions:[{name:'showMenu',label:'消息选项，复制或选择文字'}],
    onAccessibilityAction:()=>menu()} : {selectable:true}
}

export type ReplyActions={regenerate?():void,diff?():void,fork?():void,rollback?():void}
export function ReplyFooter({text,endedAt,actions={}}:{text:string,endedAt?:number,actions?:ReplyActions}) {
  const {copy,notice}=useCopy()
  const buttons=[
    ['复制',notice==='已复制'?'checkmark':'doc.on.doc',()=>copy(text)],
    ['重新生成','arrow.clockwise',actions.regenerate],
    ['差异','doc.badge.plus',actions.diff],
    ['分支','arrow.triangle.branch',actions.fork],
    ['回退','arrow.uturn.backward',actions.rollback],
  ] as const
  return <View style={[s.row,{gap:15,paddingLeft:3,minHeight:32}]}>
    {buttons.map(([label,icon,press])=>press && <Pressable key={label} accessibilityRole="button" accessibilityLabel={label}
      onPress={press} hitSlop={7} style={[s.row,{gap:5}]}>
      <Icon name={icon} size={17} color={colors.secondary} weight="semibold"/>
      {actions.regenerate && <Text style={{fontSize:13,color:colors.secondary}}>{label}</Text>}
    </Pressable>)}
    {!!notice && !actions.regenerate && <Text accessibilityLiveRegion="polite" style={s.caption}>{notice}</Text>}
    {endedAt!=null && <Text style={{marginLeft:'auto',fontSize:12,color:colors.muted}}>{actions.regenerate && notice || timeDivider(endedAt)}</Text>}
  </View>
}

export const ReadingFont=createContext<number|undefined>(undefined)
function FullReply({children,text,close}:{children:ReactNode,text:string,close():void}){
  const [size,resize]=useState(18)
  useReadingModal(true)
  return <Modal presentationStyle="fullScreen" onRequestClose={close}>
    <SafeAreaView style={{flex:1,backgroundColor:colors.paper}}>
      <View style={[s.top,{paddingHorizontal:12}]}>
        <Pressable accessibilityLabel="关闭全屏阅读" style={s.navButton} onPress={close}><Icon name="xmark" size={18}/></Pressable>
        <View style={s.row}>{['小','中','大'].map((label,i)=>{
          const font=16+i*2
          return <Pressable key={label} accessibilityRole="button" accessibilityState={{selected:size===font}}
            style={s.navButton} onPress={()=>resize(font)}>
            <Text style={{fontSize:font,color:size===font?colors.blue:colors.muted,fontWeight:size===font?'600':'400'}}>{label}</Text>
          </Pressable>
        })}</View>
        <Copy text={text} label="复制全文"/>
      </View>
      <ScrollView contentContainerStyle={{padding:20,gap:16}}>
        <ReadingFont.Provider value={size}>{children}</ReadingFont.Provider>
      </ScrollView>
    </SafeAreaView>
  </Modal>
}

export const ExpandReply=createContext<(()=>void)|undefined>(undefined)

export function ReplyBody({id,text,children,defaultExpanded,compact,header,deliveries,footer,resultRef}:{
  id:string,text:string,children:ReactNode,defaultExpanded?:boolean,compact?:boolean,
  header?:ReactNode,deliveries?:ReactNode,footer?:ReactNode,resultRef?:Ref<React.ComponentRef<typeof View>>
}){
  const {width:screenWidth,fontScale}=useWindowDimensions()
  const safe=useSafeAreaInsets()
  const contentWidth=screenWidth-safe.left-safe.right-24
  const [full,toggle]=useDisclosure('reply/'+id,defaultExpanded)
  const [reading,read]=useState(false)
  const long=exceedsLines(text,10,(contentWidth-24)/fontScale)
  const collapsed=long && !full
  const bg=useColorScheme()==='dark'?dark.surface:light.surface
  return <Pressable accessible={false} disabled={!collapsed} onPress={collapsed?toggle:undefined}
    style={[{backgroundColor:colors.surface,borderRadius:8,paddingHorizontal:12,paddingVertical:9,gap:6},
      compact?{alignSelf:'flex-start',maxWidth:contentWidth}:{width:contentWidth}]}>
    {header}
    <View ref={resultRef} collapsable={false} style={{gap:8}}>
      {deliveries}
      {children && <ExpandReply.Provider value={collapsed?toggle:undefined}>
        <View style={[{gap:8},collapsed && {maxHeight:252*fontScale,overflow:'hidden'}]}>
          {children}
          {collapsed && <View pointerEvents="none" style={{position:'absolute',left:0,right:0,bottom:0,height:58,
            backgroundImage:'linear-gradient(to bottom, '+bg+'00, '+bg+'d8 65%, '+bg+')'}}/>}
        </View>
      </ExpandReply.Provider>}
      {long && <View style={[s.row,{justifyContent:'center',gap:24}]}>
        <Pressable accessibilityRole="button" accessibilityState={{expanded:full}}
          style={[s.row,{alignSelf:'center',gap:4,minHeight:30}]} onPress={toggle}>
          <Text style={[s.summary,{color:colors.blue}]}>{full?'收起':'展开全文'}</Text>
          <Icon name={full?'chevron.up':'chevron.right'} size={full?11:12} color={colors.blue}/>
        </Pressable>
        {full && <Pressable accessibilityRole="button" style={[s.row,{gap:5,minHeight:30}]} onPress={()=>read(true)}>
          <Icon name="arrow.up.left.and.arrow.down.right" size={13} color={colors.blue}/>
          <Text style={[s.summary,{color:colors.blue}]}>全屏阅读</Text>
        </Pressable>}
      </View>}
      {reading && <FullReply text={text} close={()=>read(false)}>{children}</FullReply>}
      {footer}
    </View>
  </Pressable>
}

export function SteerLabel() {
  return <Text style={[s.caption,{alignSelf:'flex-end'}]}>插话</Text>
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

export function Prompt({ id,text, onMenu, direct }: { id?:string,text: string, onMenu?:MessageMenu,direct?:boolean }) {
  const {menu,panel}=useMessageMenu(text,onMenu)
  return <View style={direct && [s.row,{alignItems:'flex-start',justifyContent:'flex-end',gap:12}]}>
    {!direct && <View style={[s.row,{justifyContent:'flex-end',marginBottom:6}]}><Avatar user size={26}/></View>}
    <View style={{gap:6,flexShrink:1}}>
      {panel}
      {fileSections(text).map(({path,text},i)=>path ? <LocalFile key={i} path={path} input menu={menu}/> :
        <Bubble key={i} id={id && (i?id+'/'+i:id)} text={text} direct={direct} menu={menu}/>)}
    </View>
    {direct && <Avatar user/>}
  </View>
}
function Bubble({id,text,menu,direct}:{id?:string,text:string,direct?:boolean,menu:ReturnType<typeof useMessageMenu>['menu']}) {
  const [open, toggle] = useDisclosure(id && 'user/'+id)
  const {width:screenWidth,fontScale}=useWindowDimensions()
  const safe=useSafeAreaInsets()
  const contentWidth=screenWidth-safe.left-safe.right-24-(direct?52:0)
  const content=promptText(text)
  const long=exceedsLines(content,10,(contentWidth-24)/fontScale)
  const bubble=useRef<React.ComponentRef<typeof View>>(null)
  function showMenu(e?:GestureResponderEvent) {
    const frame=bubble.current?.getBoundingClientRect()
    if (!frame?.width || !frame.height) return menu(e)
    const {x,y,width,height}=frame
    menu(e,{x,y,width,height})
  }
  return <View ref={bubble} collapsable={false} style={[s.prompt,{maxWidth:contentWidth}]}>
    {direct && <View style={{position:'absolute',right:-4,top:16,width:9,height:9,backgroundColor:colors.promptBackground,transform:[{rotate:'45deg'}]}}/>}
    <Text {...messageActions(showMenu)} style={s.promptText} numberOfLines={long && !open ? 10 : undefined}>{content}</Text>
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
