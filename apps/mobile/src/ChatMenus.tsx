import type { ReactNode } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { colors } from './theme'
import { MenuItem } from './Sheet'
import { Icon, type SymbolName } from './ui'

type Action = {title:string,icon:SymbolName,press?:()=>void,label?:string}

function Shortcuts({actions}:{actions:Action[]}) {
  const visible=actions.filter((a):a is Action & {press:()=>void}=>!!a.press)
  return <View style={{flexDirection:'row',flexWrap:'wrap',paddingHorizontal:10,paddingVertical:16,rowGap:16,backgroundColor:colors.rail}}>
    {visible.map(({title,label,icon,press})=>
      <Pressable key={title} accessibilityRole="button" accessibilityLabel={label ?? title} onPress={press}
        style={({pressed})=>({flexBasis:'25%',alignItems:'center',justifyContent:'center',minHeight:84,gap:8,
          borderRadius:16,backgroundColor:pressed?colors.active:undefined})}>
        <View style={{width:60,height:60,borderRadius:14,alignItems:'center',justifyContent:'center',backgroundColor:colors.surface}}>
          <Icon name={icon} size={24} color={colors.shortcut} weight="regular"/>
        </View>
        <Text style={{fontSize:12,lineHeight:16,textAlign:'center',color:colors.soft}}>{title}</Text>
      </Pressable>)}
  </View>
}

export function AttachmentMenu({camera,library,files,fileReference,sessionReference,model,search,bookmark,voice,importFile,clearContext}:{
  camera():void,library():void,files?():void,fileReference?():void,sessionReference?():void,model?():void,search?():void,
  bookmark?():void,voice?():void,importFile?():void,clearContext?():void
}) {
  return <ScrollView keyboardShouldPersistTaps="handled" style={{flexGrow:0,maxHeight:260,backgroundColor:colors.rail,borderTopWidth:.5,borderColor:colors.line}}>
    <Shortcuts actions={[
      importFile?{title:'照片',icon:'photo',press:library}:{title:'照片和视频',label:'选择照片和视频',icon:'photo',press:library},
      {title:'拍照',icon:'camera',press:camera},
      {title:'语音对话',icon:'waveform',press:voice},
      {title:'导入文件',icon:'folder',press:importFile},
      {title:'上传文件',icon:'folder',press:files},
      {title:'引用文件',icon:'doc.text',press:fileReference},
      {title:'引用会话',icon:'bubble.left.and.bubble.right',press:sessionReference},
      {title:'引用收藏',icon:'star',press:bookmark},
      {title:'清除上下文',icon:'scissors',press:clearContext},
      {title:'模型与权限',icon:'slider.horizontal.3',press:model},
      {title:'搜索记录',icon:'magnifyingglass',press:search},
    ]}/>
  </ScrollView>
}

export function MessageActions({copy,select,insert,bookmark,children}:{
  copy?():void,select?():void,insert?():void,bookmark?():void,children?:ReactNode
}) {
  return <>
    {copy && <MenuItem icon="doc.on.doc" title="复制" onPress={copy}/>}
    {copy && select && <MenuItem icon="text.cursor" title="选择文字" short="选字" onPress={select}/>}
    {copy && insert && <MenuItem icon="square.and.pencil" title="放入输入框" short="填入" onPress={insert}/>}
    {bookmark && <MenuItem icon="star" title="收藏" onPress={bookmark}/>}
    {children}
  </>
}
