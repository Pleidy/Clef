import { easeLayout } from './Motion'
import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { Client } from './client'
import type { Session } from './tasks'
import { anchorAt, MenuItem, Sheet, type Anchor } from './Sheet'
import { waiting } from './Outgoing'
import { colors } from './theme'
import { Icon, s } from './ui'

type Entry = { id:string, text:string, count:number, steer?:()=>void, edit:()=>void, remove:()=>void, enabled:boolean }

export function queueEntries(client: Client, id: string, session?: Session): Entry[] {
  const entries: Entry[] = []
  if (session && client.timeline) for (const row of client.timeline.queue) {
    const action = (name:'取回修改'|'撤回'|'立即发送') => () => void client.queueAction(session,row,name)
    entries.push({id:row.messageId,text:row.prompt,count:client.inputs(row.messageId)?.assets.filter(a=>a.input).length ?? 0,
      enabled:client.canDecide && client.contentEnabled, steer:row.steer ? action('立即发送') : undefined,
      edit:action('取回修改'),remove:action('撤回')})
  }
  for (const m of client.local.messages) if (m.key===id && waiting(client,m)) {
    entries.push({id:m.id,text:m.draft.text,count:m.draft.photos?.length ?? 0,enabled:client.device?.access!=='readOnly',
      edit:()=>client.restore(m),remove:()=>client.edit(m)})
  }
  return entries
}

export function Queue({entries,online}:{entries: Entry[],online:boolean}) {
  const [expanded, expand] = useState(false)
  const [menu, open] = useState<{id:string,anchor:Anchor}>()
  const current = entries.find(row=>row.id===menu?.id)
  const many = entries.length > 2
  return <>
    {(many && !expanded ? entries.slice(0,1) : entries).map(row=>
      <View key={row.id} style={[s.row,{gap:8,minHeight:44,paddingLeft:12}]}>
        {online && <Icon name="list.bullet" size={16} color={colors.muted}/>}
        <Text style={[s.text,{flex:1}]}>{row.text}</Text>
        {!!row.count && <View style={[s.row,{gap:4}]} accessible accessibilityLabel={row.count+' 个附件'}>
          <Icon name="paperclip" size={14} color={colors.muted}/><Text style={s.caption}>{row.count}</Text>
        </View>}
        {row.enabled && <>
          {row.steer && <Pressable style={s.tap} accessibilityRole="button" accessibilityLabel={'插话，'+row.text} onPress={row.steer}>
            <Text style={[s.text,{color:colors.blue}]}>插话</Text>
          </Pressable>}
          <Pressable accessibilityRole="button" accessibilityLabel={'更多操作，'+row.text} style={s.tap}
            onPress={e=>open({id:row.id,anchor:anchorAt(e)})}><Icon name="ellipsis" size={17}/></Pressable>
        </>}
      </View>)}
    {many && <Pressable accessibilityRole="button" style={s.tap} accessibilityState={{expanded}} onPress={()=>{easeLayout();expand(!expanded)}}>
      <Text style={s.caption}>{expanded?'收起':'还有 '+(entries.length-1)+' 条'}</Text>
    </Pressable>}
    {menu && current?.enabled && <Sheet title="消息操作" anchor={menu.anchor} close={()=>open(undefined)}>
      <MenuItem title="修改" icon="pencil" onPress={()=>{open(undefined);current.edit()}}/>
      <MenuItem title="撤回" icon="arrow.uturn.backward" onPress={()=>{open(undefined);current.remove()}}/>
    </Sheet>}
  </>
}
