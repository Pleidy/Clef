import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { Client } from './client'
import { diffBlocks } from './reading'
import { colors } from './theme'
import { EmptyState, Icon, s } from './ui'

type Change = {path:string,from?:string,additions?:number|null,deletions?:number|null,patch?:string}
type Origin = {client?:Client,session?:string,turn?:string,merge?:boolean}

export function counts(files:Change[]) {
  return <View style={[s.row,{gap:7}]}>
    <Text style={[s.caption,{color:colors.green,fontWeight:'500'}]}>+{files.reduce((n,f)=>n+(f.additions??0),0)}</Text>
    <Text style={[s.caption,{color:colors.red,fontWeight:'500'}]}>−{files.reduce((n,f)=>n+(f.deletions??0),0)}</Text>
  </View>
}
function FileRow({file,client,session,turn,merge}:Origin & {file:Change}) {
  const [open,show]=useState(false)
  const [patch,set]=useState<{diff?:string,more?:boolean}>()
  const [note,report]=useState('')
  const diff=file.patch ?? patch?.diff
  async function press(){
    const retry=open && note==='读取失败，点按重试'
    if(!retry)show(!open)
    if(open && !retry || patch || file.patch || !client?.contentEnabled || !session || !turn || file.additions===null)return
    report('正在读取…')
    try {
      set(await client.tool({kind:'diff',session,turn,path:file.path,merge}))
      report('')
    } catch {report('读取失败，点按重试')}
  }
  return <View>
    <Pressable accessibilityRole="button" accessibilityState={{expanded:open}} style={[s.row,{minHeight:48}]} onPress={press}>
      <Icon name="doc.text" size={16} color={colors.muted}/>
      <Text style={[s.fileName,{flex:1}]}>{file.from && file.from+' → '}{file.path}</Text>
      {file.additions===null ? <Text style={s.caption}>二进制</Text> : counts([file])}
      <Icon name={open?'chevron.down':'chevron.right'} size={12} color={colors.muted}/>
    </Pressable>
    {open && (diff && diff!=='暂无可显示的差异' ? <>
      <View style={[s.block,{paddingVertical:10}]}>{diffBlocks(diff).map(({kind,text},i)=>
        <Text selectable key={i} style={[s.mono,{paddingHorizontal:10,backgroundColor:kind && colors[kind]}]}>{text}</Text>)}</View>
      {patch?.more && <Text style={s.caption}>仅显示部分改动</Text>}
    </> : note==='读取失败，点按重试' ? <Pressable accessibilityRole="button" style={s.tap} onPress={press}><Text style={s.caption}>{note}</Text></Pressable> :
      note ? <Text style={s.caption}>{note}</Text> : <EmptyState compact icon="doc.text" title="暂无可显示的差异"/>)}
  </View>
}
export function FileChanges({files,total,...origin}:Origin & {files:Change[],total?:number}) {
  if(!files.length)return <EmptyState compact icon="doc.text" title="暂无可显示的差异"/>
  return <View>
    {!origin.merge && <Text style={s.caption}>共 {total ?? files.length} 个文件{total && total>files.length ? ' · 仅显示 '+files.length+' 个' : ''}</Text>}
    {files.map(file=><FileRow key={file.path} file={file} {...origin}/>)}
  </View>
}
