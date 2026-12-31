import { createContext, useContext, useEffect, useReducer, useState } from 'react'
import { ActivityIndicator, Alert, FlatList, Image, Modal, Pressable, ScrollView, Share, Text, View, useWindowDimensions } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import type { Picture } from './attachments'
export { remotePicture, type Picture } from './attachments'
import type { Client } from './client'
import { preview } from './storage'
import { colors, sizes } from './theme'
import { useReadingModal } from './Reader'
import { PercentRing } from './PercentRing'
import { imageGrid } from './layout'
import { PhotoProgress, type PhotoUpload } from './PhotoProgress'
export type { PhotoUpload } from './PhotoProgress'
import { messageActions, type MessageMenu } from './MessageTools'
import { Icon, s } from './ui'

export const PictureConnection=createContext<Client['device']>(undefined)

function usePicture(picture:Picture,small:boolean,loaded?:(uri:string)=>void){
  const connection=useContext(PictureConnection)
  const [uri,set]=useState<string>()
  const [percent,progress]=useState<number>()
  const [request,retry]=useReducer(n=>n+1,0)
  useEffect(()=>{
    let active=true
    set(undefined)
    progress(undefined)
    if (small && picture.manual && !request) return
    void picture.load(small,small?undefined:n=>{if(active)progress(n)}).then(url=>{if(active){set(url);loaded?.(url)}},()=>{if(active)set('')})
    return ()=>{active=false}
  },[picture,request,small])
  useEffect(()=>{
    if(connection && uri==='')retry()
  },[connection])
  return {uri,percent,retry,failed:()=>{picture.invalidate?.(small);set('')}}
}

function Slide({picture,width,height,loaded}:{picture:Picture,width:number,height:number,loaded(uri:string):void}) {
  const {uri,percent,retry,failed}=usePicture(picture,false,loaded)
  return <ScrollView style={{width,height}} minimumZoomScale={1} maximumZoomScale={6} centerContent
    showsHorizontalScrollIndicator={false} showsVerticalScrollIndicator={false}>
    <View style={{width,height,alignItems:'center',justifyContent:'center'}}>
      {uri ? <Image onError={failed} accessibilityLabel={picture.name} source={{uri}} style={{width,height}} resizeMode="contain"/> :
        uri==='' ? <Pressable style={s.tap} accessibilityRole="button" onPress={retry}>
          <Text style={s.muted}>无法读取原图，点按重试</Text></Pressable> : percent!=null ?
          <PercentRing percent={percent} diameter={36} color={colors.blue} track={colors.line}/> : <ActivityIndicator color={colors.blue}/>}
    </View>
  </ScrollView>
}

export function Gallery({pictures,start,close}:{pictures:Picture[],start:number,close():void}) {
  useReadingModal(true)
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
          renderItem={({item,index:i})=>i===index?<Slide picture={item} width={width} height={height} loaded={url=>update(old=>({...old,[i]:url}))}/>:<View style={{width,height}}/>}/>}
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

export function PictureRow({pictures,left,onMenu,upload}:{
  pictures:Picture[],left?:boolean,onMenu?:MessageMenu,upload?:PhotoUpload
}) {
  const {width}=useWindowDimensions()
  const marginRight=left?0:50
  const [available,measure]=useState(width-12*2-marginRight)
  const {visible,side,extra,columns}=imageGrid(pictures.length,available)
  const align=left?'flex-start':'flex-end'
  return <View style={{alignItems:align,marginRight}} onLayout={e=>measure(e.nativeEvent.layout.width)}>
    <View style={{flexDirection:'row',flexWrap:'wrap',justifyContent:align,gap:sizes.imageGap,
      width:side*columns+sizes.imageGap*(columns-1)}}>
    {pictures.slice(0,visible).map((_,slot)=>{
      // Keep the active picture visible even when it belongs to the overflow group.
      const index=slot===visible-1 && upload && upload.index>=visible ? upload.index : slot
      const active=upload?.index===index ? upload : undefined
      return <PictureView key={index} pictures={pictures} index={index} upload={active}
        side={side} left={left} extra={slot===visible-1 && !active?extra:0} onMenu={onMenu}/>
    })}
    </View>
  </View>
}

export function PictureView({pictures,index,side,left,extra=0,onMenu,upload}:{
  pictures:Picture[],index:number,side?:number,left?:boolean,extra?:number,onMenu?:MessageMenu,upload?:PhotoUpload
}) {
  const [open,show] = useState(false)
  const picture=pictures[index]
  const [ratio,size]=useState(picture.ratio ?? 1.5)
  const {uri,retry,failed}=usePicture(picture,true)
  const single=!!side && pictures.length===1
  // Unknown dimensions reserve a square. Fit the image inside without reflowing the message.
  const frame=side ? {width:side,height:single && picture.ratio ? side/Math.max(1,picture.ratio) : side} :
    {width:'100%' as const,maxHeight:sizes.bodyImage,aspectRatio:ratio}
  const imageSize=single && uri ? {width:side*Math.min(1,ratio),height:side/Math.max(1,ratio)} : undefined
  // Leave room for both controls on unusually narrow panoramas and long screenshots.
  const mask=upload && side ? {
    width:Math.max(64,imageSize?.width ?? side),height:Math.max(64,imageSize?.height ?? side),
  } : undefined
  const label=(uri===''?'重新加载图片，':'查看图片，')+picture.name+(extra?'，另有'+extra+'张':'')
  const thumbnail=<Pressable accessibilityRole="button" accessibilityLabel={label} hitSlop={2}
      {...(onMenu && messageActions(e=>onMenu('',e)))}
      onPress={()=>uri==='' && !extra ? retry() : show(true)}
      style={[s.picture,frame,single && {alignSelf:'flex-end',width:side*Math.min(1,picture.ratio ?? 1)},
        single && !!uri && {backgroundColor:'transparent',alignItems:left?'flex-start':'flex-end',justifyContent:'flex-end'}]}>
      {uri ? <Image source={{uri}} resizeMode={side && !single?'cover':'contain'}
        style={[s.picture,imageSize ?? {width:'100%',height:'100%'}]}
        onLoad={e=>size(e.nativeEvent.source.width/e.nativeEvent.source.height)} onError={failed}/> :
        uri==='' ? side ? <Icon name="arrow.clockwise" color={colors.muted}/> : <Text style={s.muted}>无法读取图片，点按重试</Text> :
        upload ? null : picture.manual ? <Icon name="photo" color={colors.muted}/> : <ActivityIndicator color={colors.blue}/>}
      {extra>0 && <View pointerEvents="none" style={s.morePictures}><Text style={[s.title,{color:colors.onPrimary}]}>+{extra}</Text></View>}
    </Pressable>
  return <>
    {side && !left ? <View>
      {thumbnail}
      {upload && mask && <PhotoProgress {...mask} upload={upload} name={picture.name}/>}
    </View> : thumbnail}
    {!side && uri==='' && picture.path && <Pressable style={s.tap} accessibilityRole="button" onPress={()=>void preview().copyText(picture.path)}>
      <Text style={s.kicker}>复制路径</Text></Pressable>}
    {open && <Gallery pictures={pictures} start={index} close={()=>show(false)}/>}
  </>
}
