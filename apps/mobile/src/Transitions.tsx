import { requireNativeView } from 'expo'
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Animated, Easing, Keyboard, StyleSheet, useWindowDimensions, type NativeSyntheticEvent, type ViewProps } from 'react-native'
import { snapOpen, type SlideMode, type SlideEnd } from './gestures'
import { colors } from './theme'

const NativeSlide=Animated.createAnimatedComponent(requireNativeView<ViewProps & {
  mode:SlideMode|'none',travel:number,onSlide:()=>void,
  onSlideBegin(event:NativeSyntheticEvent<{mode:SlideMode}>):void,
  onSlideEnd(event:NativeSyntheticEvent<SlideEnd>):void
}>('ClefPreview'))

export function Slide({progress,mode,travel=0,begin,end,...props}:ViewProps & {
  progress:Animated.Value,mode:SlideMode|'none',travel?:number,
  begin?(mode:SlideMode):void,end(open:boolean):void
}){
  const track=useMemo(()=>Animated.event([{nativeEvent:{contentOffset:{x:progress}}}],{useNativeDriver:true}),[progress])
  return <NativeSlide {...props} mode={mode} travel={travel} onSlide={track}
    onSlideBegin={e=>begin?.(e.nativeEvent.mode)} onSlideEnd={e=>end(snapOpen(e.nativeEvent))}/>
}

export function settle(progress:Animated.Value,open:boolean){
  Animated.spring(progress,{toValue:open?1:0,stiffness:330,damping:32,mass:1,useNativeDriver:true}).start()
}

export function Transition({children,page,back,drawer=false,pull,step}:{
  children:ReactNode,page?:false|((pop:()=>void)=>ReactNode),back():void,drawer?:boolean,pull?():void,step?:string
}){
  const [progress]=useState(()=>new Animated.Value(0))
  const {width}=useWindowDimensions()
  const active=!!page
  const pulled=useRef(false)
  const latest=useRef(back)
  latest.current=back
  function slide(open:boolean){
    Animated.timing(progress,{toValue:open?1:0,duration:260,easing:Easing.bezier(.22,.75,.24,1),useNativeDriver:true})
      .start(({finished})=>{if(finished && !open)latest.current()})
  }
  useLayoutEffect(()=>{
    if(!active){progress.setValue(0);return}
    Keyboard.dismiss()
    if(!pulled.current)slide(true)
    pulled.current=false
  },[active,progress,step])
  const shift=useMemo(()=>{
    const move=(from:number,to:number)=>progress.interpolate({inputRange:[0,1],outputRange:[from,to],extrapolate:'clamp'})
    return {base:move(0,drawer?width:-width*.26),page:move(drawer?-width:width,0),shade:move(0,.14)}
  },[progress,width,drawer])
  function pop(){Keyboard.dismiss();slide(false)}
  return <Slide style={{flex:1,overflow:'hidden'}} progress={progress}
    mode={active?drawer?'dismiss':'edge':pull?'pull':'none'}
    begin={mode=>{
      Keyboard.dismiss()
      if(mode==='pull'){pulled.current=true;pull?.()}
    }} end={open=>{
      if(open)settle(progress,true)
      else slide(false)
    }}>
    <Animated.View pointerEvents={active?'none':'auto'} accessibilityElementsHidden={active}
      style={{flex:1,transform:[{translateX:active?shift.base:0}]}}>
      {children}
      {active && !drawer && <Animated.View style={[StyleSheet.absoluteFill,{backgroundColor:'black',opacity:shift.shade}]}/>}
    </Animated.View>
    {page && <Animated.View accessibilityViewIsModal onAccessibilityEscape={pop}
      style={[StyleSheet.absoluteFill,{backgroundColor:colors.page,transform:[{translateX:shift.page}] }]}>
      {page(pop)}
    </Animated.View>}
  </Slide>
}
