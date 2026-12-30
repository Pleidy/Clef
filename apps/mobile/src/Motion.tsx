import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AccessibilityInfo, Animated, AppState, Easing, Keyboard, StyleSheet, PanResponder, Pressable, useWindowDimensions, View, type ViewProps } from 'react-native'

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

const Effects = createContext({motion:false,glass:false})
export const useEffects = () => useContext(Effects)
export function useForeground(){
  const [active,set]=useState(AppState.currentState==='active')
  useEffect(()=>{const sub=AppState.addEventListener('change',s=>set(s==='active'));return ()=>sub.remove()},[])
  return active
}

export function VisualEffects({children}:{children:ReactNode}) {
  const [motion,setMotion]=useState(false)
  const [glass,setGlass]=useState(false)
  useEffect(()=>{
    const move=(off:boolean)=>setMotion(!off)
    const transparency=(off:boolean)=>setGlass(!off)
    void AccessibilityInfo.isReduceMotionEnabled().then(move)
    void AccessibilityInfo.isReduceTransparencyEnabled().then(transparency)
    const m=AccessibilityInfo.addEventListener('reduceMotionChanged',move)
    const g=AccessibilityInfo.addEventListener('reduceTransparencyChanged',transparency)
    return ()=>{m.remove();g.remove()}
  },[])
  return <Effects.Provider value={{motion,glass}}>{children}</Effects.Provider>
}

// KeyboardAvoidingView schedules a global layout animation, including recycled chat cells.
export function useKeyboardInset(bottom=0) {
  const {height}=useWindowDimensions()
  const {motion}=useEffects()
  const current=()=>{
    const y=Keyboard.isVisible() && Keyboard.metrics()?.screenY
    return y && y>0 ? Math.max(0,height-bottom-y) : 0
  }
  const [keyboard,setKeyboard]=useState(current)
  const inset=useRef(new Animated.Value(keyboard)).current
  useEffect(()=>{
    function move(toValue:number,duration=0){
      setKeyboard(toValue)
      if(!motion || !duration) return inset.setValue(toValue)
      Animated.timing(inset,{toValue,duration,easing:Easing.inOut(Easing.ease),useNativeDriver:false}).start()
    }
    const sync=()=>move(current())
    sync()
    const frame=Keyboard.addListener('keyboardWillChangeFrame',({endCoordinates:{screenY},duration})=>{
      if(screenY>0)move(Math.max(0,height-bottom-screenY),duration)
    })
    const hide=Keyboard.addListener('keyboardWillHide',e=>move(0,e.duration))
    const hidden=Keyboard.addListener('keyboardDidHide',sync)
    const shown=Keyboard.addListener('keyboardDidShow',sync)
    const app=AppState.addEventListener('change',state=>{if(state==='active')sync()})
    return ()=>{frame.remove();hide.remove();hidden.remove();shown.remove();app.remove();inset.stopAnimation()}
  },[height,bottom,motion,inset])
  return {keyboard,inset}
}

export function KeyboardPadding({bottom,style,...props}:ViewProps & {bottom?:number}) {
  const {inset}=useKeyboardInset(bottom)
  return <Animated.View {...props} style={[style,{paddingBottom:inset}]}/>
}

export function Sent({children}:{children:ReactNode}) {
  const {motion}=useEffects()
  const value=useRef(new Animated.Value(motion?0:1)).current
  useEffect(()=>{
    Animated.timing(value,{toValue:1,duration:motion?160:0,easing:Easing.out(Easing.ease),useNativeDriver:true}).start()
  },[motion,value])
  return <Animated.View style={{opacity:value,transform:[{translateY:value.interpolate({inputRange:[0,1],outputRange:[6,0]})}]}}>{children}</Animated.View>
}

export function Drawer({open,close,children}:{open:boolean,close():void,children:ReactNode}){
  const {width}=useWindowDimensions()
  const {motion}=useEffects()
  const size=Math.round(width*.88)
  const x=useRef(new Animated.Value(motion?-size:0)).current
  const [mounted,mount]=useState(open)
  const slide=(to:number)=>Animated.timing(x,{toValue:to,duration:motion?210:0,easing:Easing.out(Easing.cubic),useNativeDriver:true})
  useEffect(()=>{
    if(open){
      Keyboard.dismiss()
      if(!mounted){x.setValue(motion?-size:0);mount(true);return}
      slide(0).start()
    } else if(mounted)slide(-size).start(({finished})=>{if(finished)mount(false)})
    return ()=>x.stopAnimation()
  },[open,mounted,size,motion])
  useEffect(()=>{
    if(!mounted)return
    const app=AppState.addEventListener('change',state=>{
      if(state==='active')return
      x.setValue(open?0:-size)
      if(!open)mount(false)
    })
    return ()=>app.remove()
  },[mounted,open,size,x])
  const drag=useMemo(()=>PanResponder.create({
    onMoveShouldSetPanResponderCapture:(_,g)=>g.dx < -14 && -g.dx>Math.abs(g.dy)*1.6,
    onPanResponderGrant:()=>{x.stopAnimation();Keyboard.dismiss()},
    onPanResponderMove:(_,g)=>motion && x.setValue(Math.min(0,g.dx)),
    onPanResponderRelease:(_,g)=>-g.dx>size*.25||g.vx<-.55 ? close() : slide(0).start(),
    onPanResponderTerminate:()=>x.setValue(0)
  }),[size,x,motion])
  if (!mounted) return null
  return <View style={StyleSheet.absoluteFill} accessibilityViewIsModal onAccessibilityEscape={close}>
      <Animated.View style={{position:'absolute',inset:0,backgroundColor:'#0a0c14',opacity:x.interpolate({
        inputRange:[-size,0],outputRange:[0,.25],extrapolate:'clamp'
      })}}><Pressable style={{flex:1}} accessibilityLabel="收起侧边栏" onPress={close}/></Animated.View>
      <Animated.View {...drag.panHandlers} style={{width:size,flex:1,transform:[{translateX:x}]}}>
        {children}
      </Animated.View>
  </View>
}
