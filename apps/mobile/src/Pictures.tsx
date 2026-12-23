import { createContext, useContext, useEffect, useReducer, useState } from 'react'
import { ActivityIndicator, Alert, FlatList, Image, Modal, Pressable, ScrollView, Share, Text, View, useWindowDimensions } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import type { Picture } from './attachments'
export { remotePicture, type Picture } from './attachments'
import type { Client } from './client'
import { preview } from './storage'
import { colors } from './theme'
import { Icon, s } from './ui'

export const PictureConnection=createContext<Client['device']>(undefined)

function usePicture(picture:Picture,small:boolean,loaded?:(uri:string)=>void){
  const connection=useContext(PictureConnection)
  const [uri,set]=useState<string>()
  const [request,retry]=useReducer(n=>n+1,0)
  useEffect(()=>{
    let active=true
    set(undefined)
    void picture.load(small).then(url=>{if(active){set(url);loaded?.(url)}},()=>{if(active)set('')})
    return ()=>{active=false}
  },[picture,request])
  useEffect(()=>{
    if(connection && uri==='')retry()
  },[connection])
  return {uri,retry,failed:()=>{picture.invalidate?.(small);set('')}}
}

function Slide({picture,width,height,loaded}:{picture:Picture,width:number,height:number,loaded(uri:string):void}) {
  const {uri,retry,failed}=usePicture(picture,false,loaded)
  return <ScrollView style={{width,height}} minimumZoomScale={1} maximumZoomScale={6} centerContent
    showsHorizontalScrollIndicator={false} showsVerticalScrollIndicator={false}>
    <View style={{width,height,alignItems:'center',justifyContent:'center'}}>
      {uri ? <Image onError={failed} accessibilityLabel={picture.name} source={{uri}} style={{width,height}} resizeMode="contain"/> :
        uri==='' ? <Pressable style={s.tap} accessibilityRole="button" onPress={retry}>
          <Text style={s.muted}>无法读取原图，点按重试</Text></Pressable> : <ActivityIndicator color={colors.blue}/>}
    </View>
  </ScrollView>
}

export function Gallery({pictures,start,close}:{pictures:Picture[],start:number,close():void}) {
  const {width} = useWindowDimensions()
  const [height,measure] = useState(0)
  const [index,select] = useState(start)
  const [urls,update] = useState<Record<number,string>>({})
  const uri=urls[index]
  return <Modal presentationStyle="fullScreen" onRequestClose={close}>
    <SafeAreaView style={s.root}>
      <View style={[s.row,{paddingHorizontal:10}]}>
        <Pressable accessibilityLabel="关闭图片" accessibilityRole="button" style={s.tap} onPress={close}><Icon name="xmark"/></Pressable>
        <Text numberOfLines={1} style={[s.text,{flex:1}]}>{pictures[index].name}</Text>
        <Text style={s.caption}>{index+1} / {pictures.length}</Text>
      </View>
      <View style={{flex:1}} onLayout={e=>measure(e.nativeEvent.layout.height)}>
        {!!height && <FlatList key={width} data={pictures} horizontal pagingEnabled initialScrollIndex={index}
          initialNumToRender={1} windowSize={3} showsHorizontalScrollIndicator={false}
          getItemLayout={(_,i)=>({index:i,length:width,offset:width*i})}
          onMomentumScrollEnd={e=>select(Math.round(e.nativeEvent.contentOffset.x/width))}
          renderItem={({item,index:i})=><Slide picture={item} width={width} height={height} loaded={url=>update(old=>({...old,[i]:url}))}/>}/>}
      </View>
      <View style={[s.row,{justifyContent:'space-evenly'}]}>
        <Pressable disabled={!uri} style={s.tap} accessibilityRole="button" accessibilityLabel="保存到相册"
          onPress={async()=>Alert.alert(await preview().saveImage(uri)?'已存到相册':'保存失败，请检查相册权限')}><Text style={s.text}>保存到相册</Text></Pressable>
        <Pressable disabled={!uri} style={s.tap} accessibilityRole="button" accessibilityLabel="分享图片"
          onPress={()=>void Share.share({url:uri})}><Text style={s.text}>分享</Text></Pressable>
      </View>
    </SafeAreaView>
  </Modal>
}

export function PictureView({pictures,index}:{pictures:Picture[],index:number}) {
  const [open,show] = useState(false)
  const [ratio,size] = useState(1.5)
  const picture = pictures[index]
  const {uri,retry,failed}=usePicture(picture,true)
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel={(uri===''?'重新加载图片，':'查看图片，')+picture.name}
      onPress={()=>uri===''?retry():show(true)}
      style={{minHeight:44,alignItems:'center',justifyContent:'center',width:'100%',aspectRatio:ratio,backgroundColor:colors.rail,borderRadius:12}}>
      {uri ? <Image source={{uri}} resizeMode="contain" style={{width:'100%',height:'100%',borderRadius:12}}
        onLoad={e=>size(e.nativeEvent.source.width/e.nativeEvent.source.height)} onError={failed}/> :
        uri==='' ? <Text style={s.caption}>图片无法读取，点按重试</Text> : <ActivityIndicator color={colors.blue}/>}
    </Pressable>
    {uri==='' && picture.path && <Pressable style={s.tap} accessibilityRole="button" onPress={()=>void preview().copyText(picture.path)}>
      <Text style={s.kicker}>复制路径</Text></Pressable>}
    {open && <Gallery pictures={pictures} start={index} close={()=>show(false)}/>}
  </>
}
