import { easeLayout } from './Motion'
import { useRef, type ReactNode } from 'react'
import { AccessibilityInfo, Animated, PanResponder, KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type GestureResponderEvent } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { colors } from './theme'
import { Icon, s, type SymbolName } from './ui'

export type Anchor = { x: number, y: number }
export function anchorAt(e: GestureResponderEvent): Anchor {
  return { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY }
}

export function Sheet({ title, detail, close, children, back, done, anchor, full, disabled, modal, scrollable = true }: {
  modal?:{visible:boolean,onDismiss:()=>void}
  scrollable?: boolean
  detail?: ReactNode
  title: string, close(): void, children: ReactNode, back?: () => void, done?: () => void,
  anchor?: Anchor, full?: boolean, disabled?: boolean
}) {
  const heading = useRef<React.ComponentRef<typeof Text>>(null)
  const { width, height } = useWindowDimensions()
  const safe = useSafeAreaInsets()
  const menuWidth = Math.min(236, width - safe.left - safe.right - 24)
  const x = anchor ? Math.min(width - safe.right - menuWidth - 12, Math.max(safe.left + 12,
    anchor.x > width / 2 ? anchor.x - menuWidth + 18 : anchor.x - 22)) : 0
  const y = Math.min(height - safe.bottom, Math.max(safe.top, anchor?.y ?? 0))
  const above = y > (height + safe.top - safe.bottom) / 2
  const placement = above ? { bottom: height - y + 28, maxHeight: y - safe.top - 36 } :
    { top: y + 28, maxHeight: height - safe.bottom - y - 36 }
  const shift=useRef(new Animated.Value(0)).current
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
    onPanResponderRelease:(_,g)=>{if(g.dx>55||g.vx>.5){easeLayout();actions.current.back?.()}}
  })).current
  return <Modal {...modal} onShow={()=>{if(heading.current) AccessibilityInfo.sendAccessibilityEvent(heading.current,'focus')}} transparent animationType={anchor ? 'fade' : 'slide'} onRequestClose={back ?? close}>
    {anchor ? <View style={{ flex: 1, backgroundColor: 'rgba(12,20,32,.12)' }} onAccessibilityEscape={close}>
      <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityLabel="收起菜单"/>
      <View style={[{ position: 'absolute', left: x, width: menuWidth, backgroundColor: colors.surface, borderRadius: 20,
        boxShadow: '0 6px 28px rgba(18,30,56,.18)' }, placement]}>
        <ScrollView style={{ borderRadius: 20, overflow: 'hidden' }} bounces={false} keyboardShouldPersistTaps="handled">
          {children}
        </ScrollView>
      </View>
    </View> :
    <KeyboardAvoidingView {...edge.panHandlers} behavior="padding" style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(12,20,32,.20)' }}
      onAccessibilityEscape={back ?? close}>
      <Pressable style={{ flex: 1 }} accessibilityLabel="取消" onPress={close}/>
      <Animated.View accessibilityViewIsModal style={{ transform:[{translateY:shift}],backgroundColor: colors.surface, borderTopLeftRadius: full ? 0 : 28, borderTopRightRadius: full ? 0 : 28,
        height: full ? '100%' : detail ? '70%' : undefined, maxHeight: full ? '100%' : '92%', paddingHorizontal: 20,
        paddingTop: full ? safe.top : 9, paddingBottom: Math.max(20, safe.bottom) }}>
        <View {...header.panHandlers}>
        {!full && <View style={{ width: 40, height: 5, borderRadius: 3, backgroundColor: colors.dim, alignSelf: 'center', marginBottom: 4 }}/>}
        <View style={[s.row, { minHeight: 58, gap: 4 }]}>
          {back && <Pressable style={s.tap} onPress={()=>{easeLayout();back()}} accessibilityLabel="返回"><Icon name="chevron.left" size={16}/></Pressable>}
          <Text ref={heading} numberOfLines={2} accessibilityRole="header" style={[s.title, { flex: 1, fontSize: 20 }]}>{title}</Text>
          {detail}
          {done ? <Pressable disabled={disabled} onPress={done} hitSlop={5} style={{ backgroundColor: colors.blue, borderRadius: 18, paddingVertical: 7, paddingHorizontal: 16, opacity: disabled ? .4 : 1 }}>
            <Text style={{ color: colors.surface, fontSize: 15, fontWeight: '600' }}>完成</Text></Pressable> :
          <Pressable style={[s.circle,{width:32,height:32}]} hitSlop={6} accessibilityLabel="关闭" onPress={close}><Icon name="xmark" size={14} color={colors.soft}/></Pressable>}
        </View>
        </View>
        {scrollable ? <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" key={title}>{children}</ScrollView> : children}
      </Animated.View>
    </KeyboardAvoidingView>}
  </Modal>
}

export function MenuItem({ title, icon, onPress, danger, disabled }: {
  title: string, icon: SymbolName, onPress(): void, danger?: boolean, disabled?: boolean
}) {
  const color = danger ? colors.red : colors.ink
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
    style={({pressed}) => [s.row, { minHeight:46, paddingHorizontal:16, opacity: disabled ? .45 : 1,
      borderBottomWidth:StyleSheet.hairlineWidth, borderColor:colors.line, backgroundColor:pressed ? colors.rail : undefined }]}>
    <Text style={[s.text,{flex:1,color}]}>{title}</Text><Icon name={icon} size={16} color={color}/>
  </Pressable>
}
export function MenuBreak() { return <View style={{height:6,backgroundColor:colors.rail}}/> }

export function Option({ icon, title, detail, selected, onPress, compact, next }: {
  icon?: SymbolName, title: string, detail?: string, selected?: boolean, compact?: boolean, next?: boolean, onPress(): void
}) {
  const color = selected ? colors.blue : colors.ink
  return <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={()=>{if(next)easeLayout();onPress()}}
    style={({pressed})=>[compact ? [s.row, s.drawerAction] : s.option, { paddingHorizontal: 7, borderRadius: 13,
      backgroundColor: selected ? colors.selection : pressed ? colors.rail : undefined }]}>
    {icon && <Icon name={icon} color={color} size={compact ? 16 : 17}/>}
    <Text style={[compact ? s.drawerLabel : s.text, { flex: 1, color }]}>{title}</Text>
    {!!detail && <Text style={[s.caption,{maxWidth:'62%'}]}>{detail}</Text>}
    {selected ? <Icon name="checkmark" color={color} size={15}/> : next && <Icon name="chevron.right" color={colors.muted} size={12}/>}
  </Pressable>
}
