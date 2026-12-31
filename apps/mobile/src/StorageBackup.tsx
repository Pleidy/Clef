import { File } from 'expo-file-system'
import { useState } from 'react'
import { ActivityIndicator, Alert, ScrollView, Switch, Text, View } from 'react-native'
import { exportBackup, restoreBackup } from './backup'
import { clearTemporaryCache, storageUsage } from './cache'
import type { Direct } from './direct'
import { sizeLabel } from './documents'
import { localPreview } from './preview'
import type { useSecurity } from './security'
import { Option } from './Sheet'
import { colors } from './theme'
import { Icon, s, Tap } from './ui'

export function StorageBackup({direct,security,back}:{direct:Direct,security:ReturnType<typeof useSecurity>,back():void}){
  const [usage,refresh]=useState(()=>storageUsage(direct))
  const [busy,working]=useState(false)
  async function notifications(enabled:boolean){
    if(enabled && !await localPreview.requestNotificationPermission()){
      Alert.alert('请在系统设置中允许 Clef 发送通知')
      return
    }
    security.update({notifications:enabled})
  }
  async function backup(password:string,file?:File){
    if(!password)return Alert.alert('请输入备份口令')
    working(true)
    try{
      if(file){
        await restoreBackup(direct,password,file)
        refresh(storageUsage(direct))
        Alert.alert('恢复完成')
      }else{
        const archive=await exportBackup(direct,password)
        await localPreview.share(archive.uri)
      }
    }catch(e){
      Alert.alert(file?'无法恢复备份':'无法导出备份',file?'请检查备份文件和口令。':(e as Error).message)
    }finally{working(false)}
  }
  function prompt(file?:File){
    Alert.prompt(file?'恢复备份':'设置备份口令',
      file?'输入原口令。将合并本机数据，相同 ID 的内容以备份为准。':'请妥善保管口令，恢复时需要使用。',
      [{text:'取消',style:'cancel'},{text:file?'恢复':'导出',onPress:value=>void backup(value ?? '',file)}],'secure-text')
  }
  async function pick(){
    const selected=await File.pickFileAsync({})
    if(!selected.canceled)prompt(selected.result)
  }
  const card={backgroundColor:colors.surface,paddingHorizontal:14}
  return <View style={{flex:1}}>
    <View style={[s.top,{paddingHorizontal:8}]}>
      <Tap style={s.navButton} accessibilityLabel="返回" onPress={back}><Icon name="chevron.left"/></Tap>
      <Text style={s.navTitle}>存储与备份</Text>
      <View style={s.navButton}>{busy && <ActivityIndicator/>}</View>
    </View>
    <ScrollView contentContainerStyle={{gap:10}} pointerEvents={busy?'none':'auto'}>
      <View style={card}>
        {([['本机聊天与媒体',usage.chats],['临时缓存与缩略图',usage.cache],['收藏与配置',usage.settings]] as const).map(([title,size])=>
          <View key={title} style={[s.option,{paddingHorizontal:7}]}>
            <Text style={[s.text,{flex:1}]}>{title}</Text><Text style={s.muted}>{sizeLabel(size)}</Text>
          </View>)}
        <Option title="清理临时缓存" icon="trash" onPress={()=>{
          clearTemporaryCache(direct)
          refresh(storageUsage(direct))
          Alert.alert('已清理临时缓存')
        }}/>
      </View>
      <View style={card}>
        <Option next title="导出加密备份" icon="square.and.arrow.up" onPress={()=>prompt()}/>
        <Option next title="导入恢复备份" icon="square.and.arrow.down" onPress={()=>void pick()}/>
      </View>
      <Text style={[s.caption,{paddingHorizontal:20,lineHeight:20}]}>备份包含本机普通聊天及图片、收藏、项目备忘和 AI 助手。临时会话和钥匙串密钥仅保留在本机。</Text>
      <View style={s.listRow}>
        <Icon name="bell" color={colors.green}/>
        <Text style={[s.text,{flex:1}]}>任务状态本地通知</Text>
        <Switch value={!!security.prefs.notifications} onValueChange={notifications} trackColor={{true:colors.green}}/>
      </View>
      <Text style={[s.caption,{paddingHorizontal:20,lineHeight:20}]}>后台收到任务确认请求、完成或失败状态时提醒。系统挂起应用后暂停接收。</Text>
    </ScrollView>
  </View>
}
