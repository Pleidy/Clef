import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { Client } from './client'
import { colors } from './theme'
import { Icon, s } from './ui'

type Change = {path:string,from?:string,additions?:number|null,deletions?:number|null,patch?:string}
type Origin = {client?:Client,session?:string,turn?:string,merge?:boolean}

export function counts(files:Change[]) {
  return <>
    <Text style={{color:colors.green}}> +{files.reduce((n,f)=>n+(f.additions??0),0)}</Text>
    <Text style={{color:colors.red}}> −{files.reduce((n,f)=>n+(f.deletions??0),0)}</Text>
  </>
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
    <Pressable accessibilityRole="button" accessibilityState={{expanded:open}} style={[s.row,{minHeight:44}]} onPress={press}>
      <Icon name="doc.text" size={16} color={colors.muted}/>
      <Text style={[s.fileName,{flex:1}]}>{file.from && file.from+' → '}{file.path}</Text>
      {file.additions===null ? <Text style={s.caption}>二进制</Text> : <Text style={s.caption}>{counts([file])}</Text>}
      <Icon name={open?'chevron.down':'chevron.right'} size={12}/>
    </Pressable>
    {open && (diff ? <>
      <View style={s.block}><Text selectable style={[s.mono,{padding:10}]}>{diff.trimEnd().split('\n').map((line,i)=>
        <Text key={i} style={{backgroundColor:line.startsWith('+')?colors.add:line.startsWith('-')?colors.remove:line.startsWith('@@')?colors.selection:undefined}}>{line+'\n'}</Text>)}</Text></View>
      {patch?.more && <Text style={s.caption}>仅显示部分改动</Text>}
    </> : note==='读取失败，点按重试' ? <Pressable accessibilityRole="button" style={s.tap} onPress={press}><Text style={s.caption}>{note}</Text></Pressable> :
      <Text style={s.caption}>{note || '暂无可显示的差异'}</Text>)}
  </View>
}
export function FileChanges({files,total,...origin}:Origin & {files:Change[],total?:number}) {
  return <View>
    {!origin.merge && <Text style={s.caption}>共 {total ?? files.length} 个文件{total && total>files.length ? ' · 仅显示 '+files.length+' 个' : ''}</Text>}
    {files.map(file=><FileRow key={file.path} file={file} {...origin}/>)}
  </View>
}
