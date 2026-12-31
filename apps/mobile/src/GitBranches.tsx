import { useEffect, useState } from 'react'
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native'
import type { PhoneGitAction, PhoneGitStatus } from '@clef/contracts'
import type { Client } from './client'
import { Copy } from './MessageTools'
import { colors } from './theme'
import { EmptyState, Icon, s } from './ui'

export function GitBranches({client,session}:{client:Client,session:string}){
  const [status,set]=useState<PhoneGitStatus>()
  const [busy,hold]=useState(false)
  const [error,report]=useState('')
  const ready=client.online && client.supportsGit
  async function load(action?:PhoneGitAction){
    hold(true)
    report('')
    try {
      if(action)await client.tool(action)
      set(await client.tool({kind:'gitStatus',session}))
    } catch(e){report((e as Error).message)}
    finally{hold(false)}
  }
  useEffect(()=>{if(ready)void load()},[ready,session])
  const branch=status?status.branch:client.branch
  const writable=ready && client.canDecide && status?.writable
  const hint=!client.online?'请连接电脑后查看分支':!client.supportsGit?'请升级电脑端后管理 Git 分支':
    !client.canDecide?'当前设备仅可查看，写操作需要控制权限':status?.busy?'工作区正在使用，暂时无法修改分支':
    status?.managed?'受管工作树的任务分支请通过任务审阅流程合并。':undefined
  function confirm(name:string,merge:boolean){
    const title=merge?'合并分支':'删除分支'
    Alert.alert(title,merge?'将 '+name+' 合并到 '+branch+'？':'删除本地分支 '+name+'？仅可删除已合并的分支。',[
      {text:'取消',style:'cancel'},
      {text:merge?'合并':'删除',style:merge?'default':'destructive',
        onPress:()=>void load({kind:merge?'gitMerge':'gitDeleteBranch',session,branch:name})},
    ])
  }
  function list(names:string[],remote=false){
    if(!names.length)return null
    return <>
      <Text style={[s.muted,{marginLeft:6,marginTop:10}]}>{remote?'远程分支':'本地分支'}</Text>
      <View style={styles.card}>
        {names.map((name,i)=>{
          const current=!remote && name===branch
          return <View key={name} style={[s.row,styles.entry,i>0 && styles.line]}>
            <Icon name={current?'checkmark':remote?'cloud':'arrow.triangle.branch'} size={17} color={current?colors.green:colors.muted}/>
            <Text style={[s.text,{flex:1}]} selectable>{name}</Text>
            {current?<Text style={{color:colors.green}}>当前</Text>:writable && <>
              <Pressable style={styles.action} onPress={()=>void load({kind:'gitSwitch',session,branch:name,remote})}>
                <Text style={styles.link}>{remote?'检出':'切换'}</Text>
              </Pressable>
              {!remote && <>
                {!!branch && <Pressable style={[styles.action,styles.next]} onPress={()=>confirm(name,true)}>
                  <Text style={styles.link}>合并</Text>
                </Pressable>}
                <Pressable style={[styles.action,styles.next]} onPress={()=>confirm(name,false)}>
                  <Text style={[styles.link,{color:colors.red}]}>删除</Text>
                </Pressable>
              </>}
            </>}
          </View>
        })}
      </View>
    </>
  }
  return <View style={{gap:9,paddingVertical:12}} pointerEvents={busy?'none':'auto'}>
    {(!!status || !!branch) && <View style={[styles.card,{gap:10,paddingVertical:16}]}>
      <View style={s.row}>
        <Text style={[s.muted,{flex:1}]}>当前分支</Text>
        {status && <Text style={{fontSize:13,color:status.changes?colors.amber:colors.green,backgroundColor:status.changes?colors.rail:colors.selection,
          borderRadius:12,paddingHorizontal:10,paddingVertical:4}}>{status.changes?status.changes+' 项改动':'✓ 工作区干净'}</Text>}
      </View>
      <View style={s.row}>
        <Icon name="arrow.triangle.branch"/>
        <Text selectable style={{color:colors.ink,fontSize:21,fontWeight:'600',flexShrink:1}}>{branch||'分离 HEAD'}</Text>
        {!!branch && <Copy text={branch} label="复制分支名"/>}
      </View>
      {status && branch && <View style={s.row}>
        <Text style={[s.muted,{flexShrink:1}]}>{status.upstream?'上游 '+status.upstream:'未设置上游分支'}</Text>
        {!!status.upstream && <Text style={styles.link}>↑{status.ahead}  ↓{status.behind}</Text>}
      </View>}
      {writable && <View style={[s.row,{marginTop:6}]}>
        {!!branch && <>
          <Pressable style={styles.button} onPress={()=>void load({kind:'gitPull',session})}>
            <Icon name="arrow.down.to.line" size={15}/><Text style={s.text}>拉取</Text>
          </Pressable>
          <Pressable style={styles.button} onPress={()=>void load({kind:'gitPush',session})}>
            <Icon name="arrow.up.to.line" size={15}/><Text style={s.text}>推送</Text>
          </Pressable>
        </>}
        <Pressable style={[styles.button,{flex:1.5,backgroundColor:colors.green}]}
          onPress={()=>Alert.prompt('新建分支','从当前 HEAD 创建并切换到新分支',name=>{if(name.trim())void load({kind:'gitCreateBranch',session,branch:name.trim()})})}>
          <Icon name="plus" color={colors.onPrimary} size={15}/><Text style={[s.text,{color:colors.onPrimary}]}>新建分支</Text>
        </Pressable>
      </View>}
    </View>}
    {busy && <ActivityIndicator/>}
    {!!error && <Text style={s.muted}>{error}</Text>}
    {status && list(branch?[branch,...status.local.filter(name=>name!==branch)]:status.local)}
    {status && list(status.remote,true)}
    {hint && (status||branch?<Text style={[s.muted,{marginTop:10}]}>{hint}</Text>:<EmptyState compact icon="arrow.triangle.branch" title={hint}/>)}
  </View>
}

const styles=StyleSheet.create({
  card:{borderRadius:12,backgroundColor:colors.surface,paddingHorizontal:14},
  entry:{minHeight:54,gap:9},
  line:{borderTopColor:colors.line,borderTopWidth:0.5},
  button:{flex:1,flexDirection:'row',gap:5,alignItems:'center',justifyContent:'center',height:40,borderRadius:8,backgroundColor:colors.active},
  link:{fontSize:15,color:colors.blue},
  action:{paddingVertical:10},
  next:{paddingLeft:9,borderLeftWidth:0.5,borderLeftColor:colors.line},
})
