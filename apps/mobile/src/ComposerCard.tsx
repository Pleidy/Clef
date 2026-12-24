import { useRef, useState, type ReactElement, type ReactNode, type Ref } from 'react'
import { Alert, Modal, Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions, type TextInputProps } from 'react-native'
import type { Client } from './client'
import { primaryAction, sendMode } from './conversation'
import { active, type Session } from './tasks'
import { ComposerStatus, type Quick } from './ComposerStatus'
import { colors } from './theme'
import { Icon, s } from './ui'

export function confirmStop(client:Client,session?:Session) {
  if (!session || Date.now()-client.lastSend < 600) return
  Alert.alert('停止当前任务？',session.title,[{text:'取消'},{text:'停止',style:'destructive',onPress:()=>client.stop(session)}])
}

export function ComposerCard({client,session,id,field,input,attachments,children,quick,external,connection,
  disabled,send,steer,hint}:{
  client:Client,session?:Session,id:string,field:TextInputProps,input?:Ref<React.ComponentRef<typeof TextInput>>,attachments?:ReactNode,
  children:ReactNode,quick?:Quick,external?:ReactElement,connection():void,
  disabled:boolean,send():void,steer?():void,hint?:string
}) {
  const {height,fontScale} = useWindowDimensions()
  const card = useRef<React.ComponentRef<typeof View>>(null)
  const [menu,position] = useState<number>()
  const action = primaryAction(!!session && active(session) && client.canDecide, !disabled, !!session && client.stopping(session))
  const stopping = action==='stopping'
  const stop = () => confirmStop(client,session)
  const stopPrimary = action==='stop'
  const longPress = action==='queue'
  const immediate = sendMode(!!quick, !!steer)==='steer'
  const caption = longPress && !immediate ? '将排队' : hint
  const label = stopping ? '停止中，等待电脑确认' : stopPrimary ? '停止当前任务' : caption || (immediate ? '插话回答' : '发送消息')
  function choose() {
    card.current?.measureInWindow((_x,y)=>position(y))
  }
  return <View ref={card} collapsable={false} style={{marginHorizontal:12,marginTop:4,marginBottom:8,flexShrink:1,maxHeight:'100%',
    borderRadius:28,borderWidth:1,borderColor:colors.line,backgroundColor:colors.surface,
    boxShadow:'0 3px 15px rgba(0,0,0,.07)',paddingHorizontal:8,paddingBottom:8}}>
    <ComposerStatus client={client} session={session} id={id} quick={quick} external={external} connection={connection}
      stop={longPress ? <Pressable accessibilityRole="button" accessibilityLabel="停止当前任务" style={s.tap} onPress={stop}>
        <Icon name="stop.fill" size={16}/>
      </Pressable> : undefined}/>
    {attachments}
    <TextInput ref={input} multiline accessibilityLabel="聊天内容" placeholderTextColor={colors.muted} {...field}
      style={[s.text,{paddingHorizontal:12,paddingTop:12,paddingBottom:4,minHeight:44,maxHeight:112,flexShrink:0}]}/>
    <View style={[s.row,{gap:4,flexWrap:'wrap',flexShrink:0}]}>
      {children}
      {!stopping && !stopPrimary && !!caption && <Text numberOfLines={fontScale>1?2:1} style={[s.caption,{color:colors.blue,maxWidth:'42%'}]}>{caption}</Text>}
      <Pressable accessibilityRole="button" accessibilityLabel={label} style={s.tap} disabled={stopping || action==='disabled'}
        onPress={stopPrimary ? stop : immediate ? steer : send} onLongPress={longPress ? choose : undefined}
        accessibilityHint={longPress ? '长按选择发送方式' : undefined}
        accessibilityActions={longPress ? [{name:'menu',label:'选择发送方式'}] : undefined}
        onAccessibilityAction={longPress ? choose : undefined}>
        <View style={[s.circle,{width:36,height:36,backgroundColor:stopping ? colors.active : stopPrimary ? colors.ink : disabled ? colors.active : colors.send}]}>
          <Icon name={stopping?'circle':stopPrimary?'stop.fill':'arrow.up'} size={stopPrimary||stopping?16:20}
            color={stopping?colors.muted:stopPrimary?colors.surface:disabled?colors.muted:'#fff'}/>
        </View>
      </Pressable>
    </View>
    {menu != null && <Modal transparent animationType="fade" onRequestClose={()=>position(undefined)}>
      <View style={{flex:1}} onAccessibilityEscape={()=>position(undefined)}>
        <Pressable style={StyleSheet.absoluteFill} accessibilityLabel="收起发送方式" onPress={()=>position(undefined)}/>
        <View accessibilityViewIsModal style={{position:'absolute',right:12,bottom:Math.min(height-menu+8,height-180),width:224,
          backgroundColor:colors.surface,borderRadius:20,boxShadow:'0 4px 24px rgba(0,0,0,.16)',padding:4}}>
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
