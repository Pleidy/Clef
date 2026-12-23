import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { Client } from './client'
import { useDisclosure } from './Reader'
import { colors } from './theme'
import { Icon, s } from './ui'

type Change = {path:string,from?:string,additions?:number|null,deletions?:number|null,patch?:string}
type Origin = {client?:Client,session?:string,turn?:string,merge?:boolean}

function counts(files:Change[]) {
  return <>
    <Text style={{color:colors.green}}> +{files.reduce((n,f)=>n+(f.additions??0),0)}</Text>
    <Text style={{color:colors.red}}> −{files.reduce((n,f)=>n+(f.deletions??0),0)}</Text>
  </>
}
function FileRow({file,client,session,turn,merge}:Origin & {file:Change}) {
  const [open,toggle]=useDisclosure()
  const [patch,set]=useState<{diff?:string,more?:boolean}>()
  const [note,report]=useState('')
  const diff=file.patch ?? patch?.diff
  async function press(){
    const retry=open && note==='读取失败，点按重试'
    if(!retry)toggle()
    if(open && !retry || patch || file.patch || !client?.contentEnabled || !session || !turn || file.additions===null)return
    report('正在读取…')
    try {
      set(await client.tool({kind:'diff',session,turn,path:file.path,merge}))
      report('')
    } catch {report('读取失败，点按重试')}
  }
  return <View>
    <Pressable accessibilityRole="button" accessibilityState={{expanded:open}} style={[s.row,{minHeight:44}]} onPress={press}>
      <Text style={[s.caption,{flex:1}]}>{file.from && file.from+' → '}{file.path}</Text>
      {file.additions===null ? <Text style={s.caption}>二进制</Text> : counts([file])}
      <Icon name={open?'chevron.down':'chevron.right'} size={12}/>
    </Pressable>
    {open && (diff ? <>
      <Text selectable style={s.mono}>{diff.trimEnd().split('\n').map((line,i)=>
        <Text key={i} style={{backgroundColor:line.startsWith('+')?colors.add:line.startsWith('-')?colors.remove:undefined}}>{line+'\n'}</Text>)}</Text>
      {patch?.more && <Text style={s.caption}>仅显示部分改动</Text>}
    </> : note==='读取失败，点按重试' ? <Pressable accessibilityRole="button" style={s.tap} onPress={press}><Text style={s.caption}>{note}</Text></Pressable> :
      <Text style={s.caption}>{note || '暂无可显示的差异'}</Text>)}
  </View>
}
export function FileChanges({files,total,...origin}:Origin & {files:Change[],total?:number}) {
  const [open,toggle]=useDisclosure()
  return <View style={s.inset}>
    {!origin.merge && <Pressable accessibilityRole="button" accessibilityState={{expanded:open}} style={[s.row,{minHeight:44}]} onPress={toggle}>
      <Text style={[s.caption,{flex:1}]}>{total??files.length} 个文件变更 {total ? '· 仅显示 '+files.length+' 个' : counts(files)}</Text>
      <Icon name={open?'chevron.down':'chevron.right'} size={12}/>
    </Pressable>}
    {(open || origin.merge) && files.map(file=><FileRow key={file.path} file={file} {...origin}/>)}
  </View>
}
