import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Animated, Easing, Keyboard, LayoutAnimation, Modal, PanResponder, Pressable, useWindowDimensions, View } from 'react-native'

// Keep the original native modal mounted through dismissal. Opening another
// controller before iOS has released it can lose the presentation request.
export function useDismissal() {
  const [visible,show]=useState(true)
  const next=useRef<(()=>void)|undefined>(undefined)
  function dismiss(action:()=>void) {
    if(next.current)return
    next.current=action
    show(false)
  }
  function onDismiss(){
    const action=next.current
    next.current=undefined
    show(true)
    action?.()
  }
  return {dismiss,modal:{visible,onDismiss}}
}

export function easeLayout(){
  LayoutAnimation.configureNext({duration:185,update:{type:'easeInEaseOut'},
    create:{type:'easeInEaseOut',property:'opacity'},delete:{type:'easeInEaseOut',property:'opacity'}})
}

export function Drawer({open,close,children}:{open:boolean,close():void,children:ReactNode}){
  const {width}=useWindowDimensions()
  const size=width*.88
  const x=useRef(new Animated.Value(-size)).current
  const [mounted,mount]=useState(open)
  const slide=(to:number)=>Animated.timing(x,{toValue:to,duration:210,easing:Easing.out(Easing.cubic),useNativeDriver:true})
  useEffect(()=>{
    if(open){
      Keyboard.dismiss()
      if(!mounted){x.setValue(-size);mount(true);return}
      slide(0).start()
    } else if(mounted)slide(-size).start(({finished})=>{if(finished)mount(false)})
    return ()=>x.stopAnimation()
  },[open,mounted,size])
  const drag=useMemo(()=>PanResponder.create({
    onMoveShouldSetPanResponderCapture:(_,g)=>g.dx < -14 && -g.dx>Math.abs(g.dy)*1.6,
    onPanResponderGrant:()=>{x.stopAnimation();Keyboard.dismiss()},
    onPanResponderMove:(_,g)=>x.setValue(Math.min(0,g.dx)),
    onPanResponderRelease:(_,g)=>-g.dx>size*.25||g.vx<-.55 ? close() : slide(0).start(),
    onPanResponderTerminate:()=>slide(0).start()
  }),[size,x])
  return <Modal transparent visible={mounted} animationType="none" onRequestClose={close}>
    <View style={{flex:1}} onAccessibilityEscape={close}>
      <Animated.View style={{position:'absolute',inset:0,backgroundColor:'#0a0c14',opacity:x.interpolate({
        inputRange:[-size,0],outputRange:[0,.25],extrapolate:'clamp'
      })}}><Pressable style={{flex:1}} accessibilityLabel="收起侧边栏" onPress={close}/></Animated.View>
      <Animated.View {...drag.panHandlers} style={{width:size,flex:1,transform:[{translateX:x}]}}>
        {mounted&&children}
      </Animated.View>
    </View>
  </Modal>
}
