import { useRef, useState, type ReactNode, type Ref } from 'react'
import { Alert, Modal, Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions, type TextInputProps } from 'react-native'
import type { Client } from './client'
import { primaryAction, sendMode } from './conversation'
import { active, type Session } from './tasks'
import { ComposerStatus, type Quick } from './ComposerStatus'
import { DictationBar } from './DictationBar'
import { useDictation } from './useDictation'
import { colors } from './theme'
import { Icon, s, Tap } from './ui'

export function confirmStop(client:Client,session?:Session) {
  if (!session || Date.now()-client.lastSend < 600) return
  Alert.alert('停止当前任务？',session.title,[{text:'取消'},{text:'停止',style:'destructive',onPress:()=>client.stop(session)}])
}

export function ComposerCard({client,session,id,field,input,attachments,add,children,quick,external,connection,
  childrenButton,direct,stopDirect,importing,disabled,send,steer,hint}:{
  childrenButton?:ReactNode, direct?:boolean,stopDirect?():void
  importing?:boolean
  client:Client,session?:Session,id:string,field:TextInputProps,input?:Ref<React.ComponentRef<typeof TextInput>>,attachments?:ReactNode,
  add?:ReactNode,children:ReactNode,quick?:Quick,external?:boolean,connection():void,
  disabled:boolean,send():void,steer?():void,hint?:string
}) {
  const {height,fontScale} = useWindowDimensions()
  const voice = useDictation(direct?undefined:client, id, field)
  const holding = useRef(false)
  function release(){
    if(!holding.current)return
    holding.current=false
    voice.release()
  }
  const card = useRef<React.ComponentRef<typeof View>>(null)
  const [menu,position] = useState<number>()
  const readOnly = external && field.editable===false
  const task=external && !client.canDecide ? undefined : session
  const action = stopDirect ? 'stop' : importing ? 'disabled' : primaryAction(!!task && active(task) && client.canDecide, !disabled, !!task && client.stopping(task))
  const stopping = action==='stopping'
  const stop = stopDirect ?? (() => confirmStop(client,session))
  const stopPrimary = action==='stop'
  const longPress = action==='queue'
  const stopButton = (longPress || stopPrimary && voice.state) && <Tap accessibilityLabel="停止当前任务" style={[s.navButton,{width:32,height:40}]} onPress={stop}>
    <Icon name="stop.circle" size={26}/>
  </Tap>
  const immediate = sendMode(!!quick, !!steer)==='steer'
  const caption = longPress && !immediate ? '将排队' : hint
  const note = !voice.state && !stopping && !stopPrimary && !!hint &&
    <Text numberOfLines={fontScale>1?2:1} style={[s.caption,{color:colors.blue,maxWidth:'28%'}]}>{hint}</Text>
  const label = stopping ? '停止中，等待电脑确认' : stopPrimary ? '停止当前任务' : caption || (immediate ? '插话回答' : '发送消息')
  function choose() {
    card.current?.measureInWindow((_x,y)=>position(y))
  }
  return <View style={{flexShrink:1}}>
    {!direct && <ComposerStatus client={client} session={session} id={id} quick={quick} external={external} connection={connection}/>}
    {attachments && <View style={{marginHorizontal:10,marginTop:8}}>{attachments}</View>}
    <View style={[s.modelBar,s.row]}>
      <View style={{flex:1}}>{children}</View>
      {note}
    </View>
    <View ref={card} collapsable={false} onTouchEnd={release} onTouchCancel={release} style={[s.capsule,voice.state && {flexDirection:'column',alignItems:'stretch'}]}>
      {(voice.enabled || external) && <Tap accessibilityLabel="语音输入" accessibilityHint="轻点开始听写，或按住说话，松开转文字"
        disabled={!voice.enabled} delayLongPress={250} onLongPress={()=>{holding.current=true;voice.start()}}
        style={[s.navButton,{width:34,height:40},!voice.enabled && {opacity:0.35},
          voice.state && {position:'absolute',opacity:0}]} pointerEvents={voice.state?'none':'auto'}
        accessibilityElementsHidden={!!voice.state} onPress={voice.start}>
        <Icon name="mic.circle" size={28}/>
      </Tap>}
      {voice.state ? <DictationBar {...voice}>{stopButton}</DictationBar> : <>
      <View style={[s.fieldBox,!field.value && {height:40},readOnly && {backgroundColor:colors.policy}]}>
        <TextInput ref={input} multiline accessibilityLabel="聊天内容" placeholderTextColor={readOnly?colors.muted:colors.dim} {...field}
          selection={voice.restore} onSelectionChange={event=>voice.select(event.nativeEvent.selection)}
          style={[s.field,readOnly && {fontSize:13,color:colors.muted}]}/>
      </View>
      {childrenButton}
      {external ? <Tap disabled accessibilityLabel="添加内容" style={[s.navButton,{width:34,height:40,opacity:0.35}]}>
        <Icon name="plus.circle" size={28}/>
      </Tap> : add}
      {stopButton}
      {action!=='disabled' && <Tap accessibilityLabel={label} style={[s.tap,{minHeight:40}]} disabled={stopping}
        onPress={stopPrimary ? stop : immediate ? steer : send} onLongPress={longPress ? choose : undefined}
        accessibilityHint={longPress ? '长按选择发送方式' : undefined}
        accessibilityActions={longPress ? [{name:'menu',label:'选择发送方式'}] : undefined}
        onAccessibilityAction={longPress ? choose : undefined}>
        {stopPrimary || stopping ? <Icon name="stop.circle" size={26} color={stopping?colors.muted:colors.ink}/> :
          <View style={{backgroundColor:colors.send,height:36,minWidth:56,borderRadius:5,justifyContent:'center',alignItems:'center'}}>
            <Text style={{fontSize:15,fontWeight:'500',color:colors.onPrimary}}>{longPress && !immediate?'排队':'发送'}</Text>
          </View>}
      </Tap>}
      </>}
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
