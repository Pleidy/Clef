import { useLayoutEffect, useRef, useState, type ReactElement, type ReactNode, type Ref } from 'react'
import { Alert, Animated, Modal, Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions, type TextInputProps } from 'react-native'
import type { Client } from './client'
import { primaryAction, sendMode } from './conversation'
import { active, type Session } from './tasks'
import { ComposerStatus, type Quick } from './ComposerStatus'
import { DictationBar } from './DictationBar'
import { useDictation } from './useDictation'
import { useEffects } from './Motion'
import { colors, sizes } from './theme'
import { Fade, Glass, Icon, s, Tap } from './ui'

export function confirmStop(client:Client,session?:Session) {
  if (!session || Date.now()-client.lastSend < 600) return
  Alert.alert('停止当前任务？',session.title,[{text:'取消'},{text:'停止',style:'destructive',onPress:()=>client.stop(session)}])
}

export function ComposerCard({client,session,id,field,input,attachments,add,children,quick,external,connection,
  measureBar,importing,disabled,send,steer,hint}:{
  measureBar?(height:number):void
  importing?:boolean
  client:Client,session?:Session,id:string,field:TextInputProps,input?:Ref<React.ComponentRef<typeof TextInput>>,attachments?:ReactNode,
  add?:ReactNode,children:ReactNode,quick?:Quick,external?:ReactElement,connection():void,
  disabled:boolean,send():void,steer?():void,hint?:string
}) {
  const {height,fontScale} = useWindowDimensions()
  const voice = useDictation(client, id, field)
  const [lines,setLines]=useState(1)
  useLayoutEffect(()=>{if(!field.value)setLines(1)},[field.value])
  const {motion}=useEffects()
  const line=24*fontScale
  const fieldHeight=useRef(new Animated.Value(line+20)).current
  useLayoutEffect(()=>{
    const toValue=line*lines+20
    if(!motion)return fieldHeight.setValue(toValue)
    const change=Animated.timing(fieldHeight,{toValue,duration:160,useNativeDriver:false})
    change.start()
    return ()=>change.stop()
  },[line,lines,motion,fieldHeight])
  const card = useRef<React.ComponentRef<typeof View>>(null)
  const docked=!!session || !!external
  const [menu,position] = useState<number>()
  const action = importing ? 'disabled' : primaryAction(!!session && active(session) && client.canDecide, !disabled, !!session && client.stopping(session))
  const stopping = action==='stopping'
  const stop = () => confirmStop(client,session)
  const stopPrimary = action==='stop'
  const longPress = action==='queue'
  const stopButton = (longPress || stopPrimary && voice.state) && <Tap accessibilityLabel="停止当前任务" style={s.tap} onPress={stop}>
    <Icon name="stop.fill" size={16}/>
  </Tap>
  const immediate = sendMode(!!quick, !!steer)==='steer'
  const caption = longPress && !immediate ? '将排队' : hint
  const note = !voice.state && !stopping && !stopPrimary && !!caption &&
    <Text numberOfLines={fontScale>1?2:1} style={[s.caption,{color:colors.blue,maxWidth:'28%'},!docked && {marginBottom:12}]}>{caption}</Text>
  const label = stopping ? '停止中，等待电脑确认' : stopPrimary ? '停止当前任务' : caption || (immediate ? '插话回答' : '发送消息')
  function choose() {
    card.current?.measureInWindow((_x,y)=>position(y))
  }
  return <View style={{flexShrink:1}}>
    <ComposerStatus client={client} session={session} id={id} quick={quick} external={external} connection={connection}/>
    {attachments}
    <View onLayout={measureBar && (event=>measureBar(event.nativeEvent.layout.height))}>
    <View ref={card} collapsable={false} style={docked && {zIndex:1}}>
    {docked && <Fade capsule/>}
    <Glass style={[s.capsule,longPress && {gap:4},voice.state && {flexDirection:'column',alignItems:'stretch'}]} radius={sizes.capsule/2}>
      {voice.state ? <DictationBar {...voice}>{stopButton}</DictationBar> : <>
      {add}
      <Animated.View style={{flex:1,height:fieldHeight,overflow:'hidden'}}>
        <TextInput ref={input} multiline accessibilityLabel="聊天内容" placeholderTextColor={colors.muted} {...field}
          selection={voice.restore}
          onSelectionChange={event=>voice.select(event.nativeEvent.selection)}
          onContentSizeChange={({nativeEvent:{contentSize}})=>{
            const next=Math.min(4,Math.max(1,Math.round(contentSize.height/line)))
            setLines(next)
          }}
          scrollEnabled={lines===4}
          style={[s.field,!add && {left:8},{minHeight:line,maxHeight:line*4}]}/>
      </Animated.View>
      {!docked && note}
      {voice.enabled && <Tap accessibilityLabel="语音输入" style={s.navButton} onPress={voice.start}>
        <Icon name="mic" size={21}/>
      </Tap>}
      {stopButton}
      <Tap accessibilityLabel={label} style={s.tap} disabled={stopping || action==='disabled'}
        onPress={stopPrimary ? stop : immediate ? steer : send} onLongPress={longPress ? choose : undefined}
        accessibilityHint={longPress ? '长按选择发送方式' : undefined}
        accessibilityActions={longPress ? [{name:'menu',label:'选择发送方式'}] : undefined}
        onAccessibilityAction={longPress ? choose : undefined}>
        <View style={[s.send,(stopPrimary || !disabled && !stopping) && s.primary,{backgroundColor:stopping ? colors.disabled : stopPrimary ? colors.ink : disabled ? colors.disabled : colors.send}]}>
          <Icon name={stopping?'circle':stopPrimary?'stop.fill':'arrow.up'} size={stopPrimary||stopping?16:20}
            color={stopping?colors.muted:stopPrimary?colors.surface:disabled?colors.soft:colors.onPrimary}/>
        </View>
      </Tap>
      </>}
    </Glass>
    </View>
    {docked ? <View style={[s.modelBar,s.row]}>
      <View style={{flex:1}}>{children}</View>
      {note}
    </View> : children}
    </View>
    {menu != null && <Modal transparent animationType="fade" onRequestClose={()=>position(undefined)}>
      <View style={{flex:1}} onAccessibilityEscape={()=>position(undefined)}>
        <Pressable style={StyleSheet.absoluteFill} accessibilityLabel="收起发送方式" onPress={()=>position(undefined)}/>
        <View accessibilityViewIsModal style={[s.menu,{position:'absolute',right:12,bottom:Math.min(height-menu+8,height-180),width:224,padding:4}]}>
          {steer && <><Pressable accessibilityRole="button" style={[s.row,{gap:12,paddingHorizontal:8,minHeight:56}]}
            accessibilityState={{selected:immediate}} onPress={()=>{position(undefined);steer()}}>
            <Icon name="arrowshape.turn.up.right" size={18}/>
            <View style={{flex:1}}><Text style={s.text}>插话</Text><Text style={s.caption}>现在发给当前任务</Text></View>
            {immediate && <Icon name="checkmark" size={16} color={colors.blue}/>}
          </Pressable><View style={s.line}/></>}
          <Pressable accessibilityRole="button" accessibilityState={{selected:!immediate}} style={[s.row,{gap:12,paddingHorizontal:8,minHeight:56}]}
            onPress={()=>{position(undefined);send()}}>
            <Icon name="list.bullet" size={18}/>
            <View style={{flex:1}}><Text style={s.text}>排队</Text><Text style={s.caption}>当前任务结束后发送</Text></View>
            {!immediate && <Icon name="checkmark" size={16} color={colors.blue}/>}
          </Pressable>
        </View>
      </View>
    </Modal>}
  </View>
}
