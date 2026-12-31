import { memo, useEffect, useRef, useState } from 'react'
import { Animated, AppState, Modal, Pressable, ScrollView, Text, View, type ColorValue, useWindowDimensions } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { nativeRemote } from '../modules/clef-remote'
import type { Direct, DirectModel, LocalChat } from './direct'
import { localPreview } from './preview'
import { listen, notice } from './useDictation'
import { speechSentences } from './voice'
import { useEffects } from './Motion'
import { colors } from './theme'
import { Icon, s, Tap, type SymbolName } from './ui'

const phases={'正在聆听…':'#0FAB98','思考中…':'#8172ED','正在播报…':'#16BEB4','已暂停':'#87949B'}
type Phase=keyof typeof phases
const Orb=memo(function Orb({phase}:{phase:Phase}){
  const [pulse]=useState(()=>new Animated.Value(0))
  const {motion}=useEffects()
  const {height}=useWindowDimensions()
  const side=Math.min(184,height*.215)
  const tint=phases[phase]
  useEffect(()=>{
    if(!motion || phase==='已暂停')return
    const duration=phase==='正在播报…'?430:1050
    const animation=Animated.loop(Animated.sequence([
      Animated.timing(pulse,{toValue:1,duration,useNativeDriver:true}),
      Animated.timing(pulse,{toValue:0,duration,useNativeDriver:true}),
    ]))
    animation.start()
    return ()=>animation.stop()
  },[pulse,motion,phase])
  return <Animated.View style={{alignItems:'center',justifyContent:'center',height:side*1.5,
    transform:[{scale:pulse.interpolate({inputRange:[0,1],outputRange:[.96,1.04]})}]}}>
    {[1.3,1.15].map(scale=><View key={scale} style={{position:'absolute',width:side*scale,height:side*scale,borderRadius:side,
      borderWidth:1,borderColor:tint+'32',backgroundColor:tint+'08'}}/>)}
    <View style={{width:side,height:side,borderRadius:side/2,boxShadow:'0 12px 55px '+tint+'50'}}>
      <View style={{flex:1,overflow:'hidden',borderRadius:side/2,alignItems:'center',justifyContent:'center',
        backgroundImage:'linear-gradient(135deg, #EDFFFA 4%, '+tint+' 48%, #73D9EA 91%)'}}>
        {[-24,28].map((angle,i)=><View key={i} style={{position:'absolute',top:side*(.43+i*.09),left:-side*.2,
          height:side*.76,width:side*1.4,borderRadius:side,transform:[{rotate:angle+'deg'}],
          backgroundImage:'linear-gradient(165deg, #FFFFFF99, #8BFFDA22)'}}/>)}
        <View style={[s.row,{gap:3}]}>
          {[10,16,26,18,36,55,34,22,44,66,39,25,16,32,23,14,10].map((h,i)=>
            <Animated.View key={i} style={{width:4,height:h,borderRadius:3,backgroundColor:'white',
              transform:[{scaleY:pulse.interpolate({inputRange:[0,1],outputRange:i%2?[.52,1]:[1,.6]})}]}}/>)}
        </View>
      </View>
    </View>
  </Animated.View>
})

export function VoiceChat({direct,chat,model}:{direct:Direct,chat:LocalChat,model:DirectModel}){
  const [phase,status]=useState<Phase>('正在聆听…')
  const [question,ask]=useState('')
  const [answer,reply]=useState('')
  const [muted,mute]=useState(false)
  const silent=useRef(false)
  const scroll=useRef<React.ComponentRef<typeof ScrollView>>(null)
  const interrupt=useRef<()=>void>(undefined)
  useEffect(()=>{
    let bridge:ReturnType<typeof nativeRemote>
    try{bridge=nativeRemote()}catch{status('已暂停');return}
    let session:ReturnType<typeof listen>|undefined
    let pause:ReturnType<typeof setTimeout>
    let turn=0
    let spoken=0
    let playback:Promise<void>|undefined
    function stop(){
      turn++
      clearTimeout(pause)
      session?.cancel()
      session=undefined
      void localPreview.stopSpeaking()
      direct.interruptVoice(chat)
      playback=undefined
    }
    function hear(){
      status('正在聆听…')
      session=listen(bridge,state=>{
        if(state.phase!=='listening'||!state.text)return
        ask(state.text)
        clearTimeout(pause)
        pause=setTimeout(()=>session?.finish(),950)
      },result=>{
        session=undefined
        clearTimeout(pause)
        const text=result.text?.trim()
        if(text && (result.phase==='done'||result.phase==='interrupted') && AppState.currentState==='active')void send(text)
        else{status('已暂停');notice(result)}
      })
    }
    function render(text:string,final=false){
      reply(text)
      const {sentences,rest}=speechSentences(text.slice(spoken),final)
      spoken=text.length-rest.length
      if(!silent.current)for(const sentence of sentences){
        status('正在播报…')
        playback=localPreview.speak(sentence)
      }
    }
    async function send(text:string){
      const current=++turn
      spoken=0
      playback=undefined
      ask(text);reply('');status('思考中…')
      const error=await direct.send(chat,model,text,undefined,null)
      if(current!==turn)return
      const message=chat.messages.at(-1)!
      if(error || message.error){reply(error || message.error!);status('已暂停');return}
      render(message.text,true)
      await playback
      if(current===turn)hear()
    }
    const unsubscribe=direct.subscribe(chat.id,()=>{
      const live=direct.live.get(chat.id)
      if(live)render(live.text)
    })
    interrupt.current=()=>{
      stop()
      ask('');reply('')
      hear()
    }
    let background=false
    const sub=AppState.addEventListener('change',state=>{
      if(state==='background'){background=true;stop();status('已暂停')}
      if(state==='active' && background){background=false;hear()}
    })
    hear()
    return ()=>{sub.remove();unsubscribe();stop();interrupt.current=undefined}
  },[direct,chat,model.id])
  function end(){
    direct.voiceMode(false)
  }
  function button(label:string,icon:SymbolName,press:()=>void,bg:ColorValue,fg:ColorValue){
    return <Pressable style={{flex:1,alignItems:'center',gap:11}} onPress={press} accessibilityRole="button" accessibilityLabel={label}>
      <View style={{width:64,height:64,borderRadius:32,alignItems:'center',justifyContent:'center',backgroundColor:bg,boxShadow:'0 3px 16px #0000000A'}}>
        <Icon name={icon} color={fg} size={26}/>
      </View>
      <Text style={[s.caption,{color:colors.ink}]}>{label}</Text>
    </Pressable>
  }
  return <Modal animationType="slide" onRequestClose={end}>
    <SafeAreaView style={{flex:1,backgroundColor:colors.rail,paddingHorizontal:12}}>
      <View style={s.top}>
        <Tap style={s.navButton} onPress={end} accessibilityLabel="返回"><Icon name="chevron.left"/></Tap>
        <View style={[s.col,{alignItems:'center'}]}><Text style={s.navTitle} numberOfLines={1}>{chat.model}</Text><Text style={s.caption}>{model.name}</Text></View>
        <View style={s.navButton}/>
      </View>
      <View style={{flex:1.55,justifyContent:'center',gap:10}}>
        <Orb phase={phase}/>
        <Text style={{textAlign:'center',color:phases[phase],fontSize:15,fontWeight:'600'}}>{phase}</Text>
      </View>
      <View style={{flex:1,paddingHorizontal:20,gap:14}}>
        <Text style={[s.muted,{textAlign:'center',fontSize:16}]} numberOfLines={2}>{question}</Text>
        <ScrollView ref={scroll} showsVerticalScrollIndicator={false} onContentSizeChange={()=>scroll.current?.scrollToEnd({animated:false})}>
          <Text style={[s.text,{textAlign:'center',fontSize:21,lineHeight:34,fontWeight:'600'}]}>{answer}</Text>
        </ScrollView>
      </View>
      <View style={[s.row,{paddingVertical:22,gap:0}]}>
        {button(muted?'取消静音':'静音',muted?'speaker.wave.2':'speaker.slash',()=>{
          silent.current=!silent.current
          mute(silent.current)
          if(silent.current)void localPreview.stopSpeaking()
        },colors.surface,colors.ink)}
        {button('打断 / 说下一句','waveform',()=>interrupt.current?.(),'#222629','white')}
        {button('结束通话','phone.down.fill',end,'#FA5151','white')}
      </View>
    </SafeAreaView>
  </Modal>
}
