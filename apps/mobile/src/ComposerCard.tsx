import { useRef, useState, type ReactNode, type Ref } from 'react'
import { haptic } from './haptic'
import { Alert, Animated, Keyboard, Modal, Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions, type TextInputProps } from 'react-native'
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
  const [talk,setTalk]=useState(false)
  const [fade]=useState(()=>new Animated.Value(1))
  const [cancel,setCancel]=useState(false)
  const startY=useRef(0)
  const focusKeyboard=useRef(false)
  function switchMode(next:boolean){
    focusKeyboard.current=!next
    if(next)Keyboard.dismiss()
    setTalk(next)
    fade.setValue(0)
    Animated.timing(fade,{toValue:1,duration:155,useNativeDriver:true}).start()
    haptic('selection')
  }
  function release(discard:boolean){
    setCancel(false)
    if(discard){voice.cancel();haptic('warning')}
    else{voice.release();setTalk(false)}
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
    {voice.state && <View style={{paddingHorizontal:12}}>
      <DictationBar {...voice}>{stopButton}</DictationBar>
    </View>}
    <View ref={card} collapsable={false} style={s.capsule}>
      {(voice.enabled || external) && <Tap accessibilityLabel={talk?'键盘输入':'语音输入'}
        disabled={!voice.enabled || !!voice.state} style={[s.navButton,{width:34,height:40},!voice.enabled && {opacity:0.35}]}
        onPress={()=>switchMode(!talk)}>
        <Icon name={talk?'keyboard':'mic.circle'} size={28}/>
      </Tap>}
      <Animated.View style={[s.fieldBox,{opacity:fade},(talk || !field.value) && {height:40},readOnly && {backgroundColor:colors.policy}]}>
        {talk && voice.enabled?<View accessible accessibilityRole="button" accessibilityLabel="按住说话" accessibilityHint="松开转文字，上滑取消"
          style={[s.tap,{flex:1,minHeight:40,backgroundColor:cancel?colors.red:voice.state?colors.active:colors.surface}]}
          onStartShouldSetResponder={()=>!voice.state} onResponderGrant={e=>{startY.current=e.nativeEvent.pageY;voice.start()}}
          onResponderMove={e=>{
            const next=startY.current-e.nativeEvent.pageY>50
            if(next!==cancel){setCancel(next);haptic('selection')}
          }}
          onResponderRelease={e=>release(startY.current-e.nativeEvent.pageY>50)} onResponderTerminate={()=>release(true)}>
          <Text style={[s.text,{fontWeight:'600',color:cancel?'white':colors.ink}]}>
            {cancel?'松开取消':voice.state?'松开转文字 · 上滑取消':'按住说话'}
          </Text>
        </View>:
        <TextInput ref={input} autoFocus={focusKeyboard.current} multiline accessibilityLabel="聊天内容" placeholderTextColor={readOnly?colors.muted:colors.dim} {...field}
          selection={voice.restore} onSelectionChange={event=>voice.select(event.nativeEvent.selection)}
          editable={!voice.state && field.editable!==false} style={[s.field,readOnly && {fontSize:13,color:colors.muted}]}/>}
      </Animated.View>
      {childrenButton}
      {external ? <Tap disabled accessibilityLabel="添加内容" style={[s.navButton,{width:34,height:40,opacity:0.35}]}>
        <Icon name="plus.circle" size={28}/>
      </Tap> : add}
      {!voice.state && stopButton}
      {!voice.state && action!=='disabled' && <Tap accessibilityLabel={label} style={[s.tap,{minHeight:40}]} disabled={stopping}
        onPress={stopPrimary ? stop : immediate ? steer : send} onLongPress={longPress ? choose : undefined}
        accessibilityHint={longPress ? '长按选择发送方式' : undefined}
        accessibilityActions={longPress ? [{name:'menu',label:'选择发送方式'}] : undefined}
        onAccessibilityAction={longPress ? choose : undefined}>
        {stopPrimary || stopping ? <Icon name="stop.circle" size={26} color={stopping?colors.muted:colors.ink}/> :
          <View style={{backgroundColor:colors.send,height:36,minWidth:56,borderRadius:5,justifyContent:'center',alignItems:'center'}}>
            <Text style={{fontSize:15,fontWeight:'500',color:colors.onPrimary}}>{longPress && !immediate?'排队':'发送'}</Text>
          </View>}
      </Tap>}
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
