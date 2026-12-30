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
  const columns=visible.length===4 ? 2 : 3
  if (fontScale>1.35 && compact) return <>{visible.map(a=>
    <ActionRow key={a.title} title={a.title} icon={a.icon} press={a.press}/>)}</>
  return <View style={{flexDirection:'row',flexWrap:'wrap',paddingHorizontal:6,paddingVertical:compact?4:6}}>
    {visible.map(({title,label,icon,blue,press})=>
      <Pressable key={title} accessibilityRole="button" accessibilityLabel={label ?? title} onPress={press}
        style={({pressed})=>({flexBasis:columns===2?'50%':'33.333%',flexGrow:1,minWidth:Math.ceil(74*fontScale),maxWidth:'100%',
          alignItems:'center',justifyContent:'center',minHeight:compact?62:66,paddingVertical:8,gap:6,
          borderRadius:16,backgroundColor:pressed?colors.active:undefined})}>
        <Icon name={icon} size={compact?18:22} color={blue?colors.blue:colors.ink}/>
        <Text style={{fontSize:sizes.small,lineHeight:18,fontWeight:'500',textAlign:'center',color:colors.ink}}>{title}</Text>
      </Pressable>)}
  </View>
}

export function AttachmentMenu({camera,library,files,fileReference,sessionReference,delegate,paste}:{
  camera():void,library():void,files?():void,fileReference?():void,sessionReference?():void,delegate?():void,paste?():void
}) {
  return <>
    <Shortcuts actions={[
      {title:'拍照',icon:'camera',blue:true,press:camera},
      {title:'照片和视频',label:'选择照片和视频',icon:'photo',blue:true,press:library},
      {title:'上传文件',icon:'folder',blue:true,press:files},
      {title:'引用文件',icon:'doc.text',press:fileReference},
      {title:'引用会话',icon:'bubble.left.and.bubble.right',press:sessionReference},
      {title:'派发子会话',icon:'arrow.triangle.branch',press:delegate},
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
