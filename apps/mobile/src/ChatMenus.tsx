import type { ReactNode } from 'react'
import { Pressable, Text, useWindowDimensions, View } from 'react-native'
import { colors, sizes } from './theme'
import { Icon, type SymbolName } from './ui'

type Action = {title:string,icon:SymbolName,press?:()=>void,label?:string,blue?:boolean}

function Divider() {
  return <View style={{height:.5,marginHorizontal:14,backgroundColor:colors.line}}/>
}

export function ActionRow({title,icon,press,danger=false}:{title:string,icon:SymbolName,press():void,danger?:boolean}) {
  const color=danger ? colors.red : colors.ink
  return <>
    {danger && <Divider/>}
    <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={press}
      style={({pressed})=>({flexDirection:'row',alignItems:'center',gap:14,paddingHorizontal:20,paddingVertical:10,
        minHeight:46,backgroundColor:pressed?colors.active:undefined})}>
      <Icon name={icon} size={18} color={color}/>
      <Text style={{fontSize:15,lineHeight:21,flexShrink:1,color}}>{title}</Text>
    </Pressable>
  </>
}

function Shortcuts({actions,compact=false}:{actions:Action[],compact?:boolean}) {
  const {fontScale}=useWindowDimensions()
  const visible=actions.filter((a):a is Action & {press:()=>void}=>!!a.press)
  const columns=compact ? 3 : 4
  if (fontScale>1.35 && compact) return <>{visible.map(a=>
    <ActionRow key={a.title} title={a.title} icon={a.icon} press={a.press}/>)}</>
  return <View style={{flexDirection:'row',flexWrap:'wrap',paddingHorizontal:6,paddingVertical:compact?4:6}}>
    {visible.map(({title,label,icon,blue,press})=>
      <Pressable key={title} accessibilityRole="button" accessibilityLabel={label ?? title} onPress={press}
        style={({pressed})=>({flexGrow:compact?1:0,flexBasis:columns===4?'25%':'33.333%',minWidth:compact?Math.ceil(74*fontScale):undefined,maxWidth:'100%',
          alignItems:'center',justifyContent:'center',minHeight:compact?62:66,paddingVertical:8,gap:6,
          borderRadius:16,backgroundColor:pressed?colors.active:undefined})}>
        <View style={!compact && {width:62,height:62,borderRadius:12,alignItems:'center',justifyContent:'center',backgroundColor:colors.surface}}>
          <Icon name={icon} size={compact?18:26} color={blue?colors.blue:colors.ink}/>
        </View>
        <Text style={{fontSize:sizes.small,lineHeight:18,fontWeight:'500',textAlign:'center',color:colors.ink}}>{title}</Text>
      </Pressable>)}
  </View>
}

export function AttachmentMenu({camera,library,files,fileReference,sessionReference,model,delegate,search,paste}:{
  camera():void,library():void,files?():void,fileReference?():void,sessionReference?():void,model?():void,delegate?():void,search?():void,paste?():void
}) {
  return <>
    <Shortcuts actions={[
      {title:'照片和视频',label:'选择照片和视频',icon:'photo',blue:true,press:library},
      {title:'拍照',icon:'camera',blue:true,press:camera},
      {title:'上传文件',icon:'folder',blue:true,press:files},
      {title:'引用文件',icon:'doc.text',press:fileReference},
      {title:'引用会话',icon:'bubble.left.and.bubble.right',press:sessionReference},
      {title:'模型与权限',icon:'slider.horizontal.3',press:model},
      {title:'派发子会话',icon:'arrow.triangle.branch',press:delegate},
      {title:'搜索记录',icon:'magnifyingglass',press:search},
    ]}/>
    {paste && <><Divider/><ActionRow title="粘贴图片" icon="doc.on.clipboard" press={paste}/></>}
  </>
}

export function MessageActions({copy,select,insert,children}:{
  copy?():void,select?():void,insert?():void,children?:ReactNode
}) {
  return <>
    {copy && <><Shortcuts compact actions={[
      {title:'复制',icon:'doc.on.doc',press:copy},
      {title:'选择文字',icon:'text.cursor',press:select},
      {title:'放入输入框',icon:'pencil',press:insert},
    ]}/>{children && <Divider/>}</>}
    {children && <View style={{paddingVertical:4}}>{children}</View>}
  </>
}
