import { useEffects, KeyboardPadding } from './Motion'
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { AccessibilityInfo, Animated, AppState, PanResponder, Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type ColorValue, type GestureResponderEvent } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { menuPlacement, type MenuAnchor } from './layout'
import { colors, sizes, shadow } from './theme'
import { Glass, Icon, s, type SymbolName } from './ui'

const Floating=createContext(false)
export type Anchor = { x: number, y: number, before?:number, after?:number }
export function anchorAt(e: GestureResponderEvent): Anchor {
  return { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY }
}

export function Sheet({ height:sheetHeight, backgroundColor, title, detail, multiline, close, children, back, done, anchor, full, disabled, modal, scrollable = true }: {
  modal?:{visible:boolean,onDismiss:()=>void}
  height?: `${number}%`
  backgroundColor?: ColorValue
  scrollable?: boolean
  multiline?: boolean
  detail?: ReactNode
  title: string, close(): void, children: ReactNode, back?: () => void, done?: () => void,
  anchor?: MenuAnchor, full?: boolean, disabled?: boolean
}) {
  const {motion}=useEffects()
  const heading = useRef<React.ComponentRef<typeof Text>>(null)
  const { width, height } = useWindowDimensions()
  const safe = useSafeAreaInsets()
  const [contentWidth,measure]=useState(0)
  const [end,atEnd]=useState(false)
  const placement=anchor && menuPlacement(anchor,width,height,safe,contentWidth || width)
  const more=placement && contentWidth>placement.width && !end
  const shift=useRef(new Animated.Value(0)).current
  useEffect(()=>{
    const app=AppState.addEventListener('change',state=>{if(state!=='active')shift.setValue(0)})
    return ()=>app.remove()
  },[shift])
  const actions=useRef({back,close})
  actions.current={back,close}
  const header=useRef(PanResponder.create({
    onMoveShouldSetPanResponder:(_,g)=>g.dy>7 && g.dy>Math.abs(g.dx),
    onPanResponderMove:(_,g)=>shift.setValue(Math.max(0,g.dy)),
    onPanResponderRelease:(_,g)=>{
      if(g.dy>72||g.vy>.65)actions.current.close()
      Animated.spring(shift,{toValue:0,useNativeDriver:true,overshootClamping:true}).start()
    },
    onPanResponderTerminate:()=>shift.setValue(0)
  })).current
  const edge=useRef(PanResponder.create({
    onMoveShouldSetPanResponderCapture:(_,g)=>!!actions.current.back&&(g.moveX-g.dx)<30&&g.dx>12&&g.dx>Math.abs(g.dy)*1.5,
    onPanResponderRelease:(_,g)=>{if(g.dx>55||g.vx>.5){actions.current.back?.()}}
  })).current
  return <Modal {...modal} onShow={()=>{if(heading.current) AccessibilityInfo.sendAccessibilityEvent(heading.current,'focus')}} transparent animationType={anchor ? 'fade' : motion ? 'slide' : 'none'} onRequestClose={back ?? close}>
    {placement ? <View style={{flex:1}} onAccessibilityEscape={close}>
      <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityRole="button" accessibilityLabel="收起菜单"/>
      <Glass frosted radius={22} style={[{position:'absolute',boxShadow:shadow.menu,opacity:contentWidth?1:0},placement]}>
        <View style={{borderRadius:22,overflow:'hidden',height:sizes.tap}}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} bounces={false} keyboardShouldPersistTaps="handled"
            onContentSizeChange={w=>measure(w)} onScroll={({nativeEvent:e})=>atEnd(e.contentOffset.x+e.layoutMeasurement.width>=e.contentSize.width-1)}
            contentContainerStyle={{alignItems:'center'}}>
            <Floating.Provider value>{children}</Floating.Provider>
          </ScrollView>
          {more && <View pointerEvents="none" style={{position:'absolute',right:0,top:0,bottom:0,width:24,
            alignItems:'center',justifyContent:'center',backgroundColor:colors.glass}}>
            <Icon name="chevron.right" size={12} color={colors.soft}/>
          </View>}
        </View>
      </Glass>
    </View> :
    <KeyboardPadding {...edge.panHandlers} style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(12,20,32,.20)' }}
      onAccessibilityEscape={back ?? close}>
      <Pressable style={{ flex: 1 }} accessibilityLabel="取消" onPress={close}/>
      <Animated.View accessibilityViewIsModal style={[full ? {backgroundColor:colors.page} : s.sheet,backgroundColor != null && {backgroundColor},{ transform:motion?[{translateY:shift}]:undefined,
        height: sheetHeight ?? (full ? '100%' : multiline ? '73%' : detail ? '70%' : undefined), maxHeight: full ? '100%' : '92%', paddingHorizontal: full ? sizes.margin : 12,
        paddingTop: full ? safe.top : 6, paddingBottom: Math.max(20, safe.bottom) }]}>
        <View {...header.panHandlers}>
          {!full && <View style={{width:36,height:4,borderRadius:2,backgroundColor:colors.handle,alignSelf:'center'}}/>}
          <View style={[s.row,{minHeight:full?44:50,gap:0}]}>
            <View style={s.navButton}>
              {back && <Pressable style={s.tap} onPress={back} accessibilityLabel="返回"><Icon name="chevron.left" size={17}/></Pressable>}
            </View>
            {multiline ? <View ref={heading} style={{flex:1,flexDirection:'row',flexWrap:'wrap',justifyContent:'center'}}
              accessible accessibilityRole="header" accessibilityLabel={title}>
              {title.split('，').map((part,i,all)=><Text key={i} style={s.navTitle}>{part}{i<all.length-1?'，':''}</Text>)}
            </View> : <Text ref={heading} numberOfLines={2} accessibilityRole="header" style={[s.navTitle,{flex:1}]}>{title}</Text>}
            {done ? <Pressable disabled={disabled} onPress={done} style={s.navButton}>
              <Text style={{fontSize:15,color:disabled?colors.muted:colors.green,fontWeight:'600'}}>完成</Text>
            </Pressable> :
            <Pressable style={s.navButton} accessibilityLabel="关闭" onPress={close}><Icon name="xmark" size={17} color={colors.soft} weight="regular"/></Pressable>}
          </View>
          {detail}
        </View>
        {scrollable ? <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" key={multiline?undefined:title}>{children}</ScrollView> : children}
      </Animated.View>
    </KeyboardPadding>}
  </Modal>
}

export function MenuItem({ title, short, icon, onPress, danger, disabled }: {
  title: string, short?:string, icon: SymbolName, onPress(): void, danger?: boolean, disabled?: boolean
}) {
  const color = disabled ? colors.muted : danger ? colors.red : colors.ink
  if(useContext(Floating))return <Pressable accessibilityRole="button" accessibilityLabel={title} disabled={disabled} onPress={onPress}
    style={({pressed})=>({height:sizes.tap,justifyContent:'center',paddingHorizontal:16,backgroundColor:pressed?colors.active:undefined})}>
    <Text numberOfLines={1} style={{fontSize:14,fontWeight:'500',color}}>{short ?? title}</Text>
    <View style={{position:'absolute',right:0,width:.5,height:18,backgroundColor:colors.line}}/>
  </Pressable>
  return <Pressable accessibilityRole="button" accessibilityLabel={title} disabled={disabled} onPress={onPress}
    style={({pressed}) => [s.row, { minHeight:46, paddingHorizontal:16,
      borderBottomWidth:StyleSheet.hairlineWidth, borderColor:colors.line, backgroundColor:pressed ? colors.rail : undefined }]}>
    <Text style={[s.text,{flex:1,color}]}>{title}</Text><Icon name={icon} size={16} color={color}/>
  </Pressable>
}

export function Option({ icon, title, detail, selected, onPress, compact, next }: {
  icon?: SymbolName, title: string, detail?: string, selected?: boolean, compact?: boolean, next?: boolean, onPress(): void
}) {
  const color = selected ? colors.green : colors.ink
  return <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress}
    style={({pressed})=>[compact ? [s.row, s.drawerAction] : s.option, { paddingHorizontal: 7, borderRadius: 13,
      backgroundColor: selected ? colors.selection : pressed ? colors.rail : undefined }]}>
    {icon && <Icon name={icon} color={color} size={compact ? 16 : 17}/>}
    <Text style={[compact ? s.drawerLabel : s.text, { flex: 1, color }]}>{title}</Text>
    {!!detail && <Text style={[s.muted,{maxWidth:'62%',color:colors.soft}]}>{detail}</Text>}
    {selected ? <Icon name="checkmark" color={color} size={15}/> : next && <Icon name="chevron.right" color={colors.muted} size={12}/>}
  </Pressable>
}
