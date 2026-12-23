import { useState } from 'react'
import { Gallery, type Picture } from './Pictures'
import { Image, Pressable, Text, View } from 'react-native'
import type { Client } from './client'
import { Attachments } from './Activity'
import { Prompt } from './MessageTools'
import { image, preview } from './storage'
import { sizeLabel } from './documents'
import type { Photo, Session } from './tasks'
import { colors } from './theme'
import { Icon, s } from './ui'

export function DraftFile({ photo, photos, remove, client }: { photo: Photo, photos: Photo[], remove?():void, client:Client }) {
  const [gallery,show]=useState<{pictures:Picture[],start:number}>()
  const name = photo.name ?? '照片.' + photo.extension
  const uri = image(photo).uri
  return <View style={[s.row, { backgroundColor:colors.rail, borderRadius:12, paddingLeft:6, gap:0 }]}>
    <Pressable style={[s.row, { minHeight:52, width:176 }]} accessibilityRole="button" accessibilityLabel={'预览' + name}
      onPress={async () => {
        const images=photos.filter(p=>/^(png|jpe?g|heic|webp|gif)$/i.test(p.extension))
        if(images.includes(photo))show({start:images.indexOf(photo),pictures:images.map(p=>({name:p.name??'照片.'+p.extension,load:async()=>image(p).uri}))})
        else if (!await preview().open(uri, false)) client.issue('无法预览此文件。')
      }}>
      {/^(png|jpe?g|heic|webp|gif)$/i.test(photo.extension) ?
        <Image source={{uri}} style={{width:44,height:44,borderRadius:8}}/> : <Icon name="doc.text" size={24}/>}
      <View style={{flex:1}}>
        <Text numberOfLines={1} ellipsizeMode="middle" style={s.text}>{name}</Text>
        <Text style={s.caption}>{sizeLabel(photo.size)}</Text>
      </View>
    </Pressable>
    {gallery && <Gallery {...gallery} close={()=>show(undefined)}/>}
    {remove && <Pressable accessibilityLabel={'移除' + name} accessibilityRole="button" style={s.tap} onPress={remove}>
      <Icon name="xmark.circle.fill"/>
    </Pressable>}
  </View>
}

function Action({title, press}: {title:string, press():void}) {
  return <Pressable accessibilityLabel={title} accessibilityRole="button" onPress={press} style={[s.chip,{minWidth:44}]}>
    <Text style={s.text}>{title}</Text>
  </Pressable>
}

export function Outgoing({client, session, id}: {client:Client, session?:Session, id:string}) {
  const history = session && client.timeline
  const queued = history?.queue ?? []
  const seen = new Set(queued.map(m => m.messageId))
  for (const messages of history?.steers.values() ?? []) for (const m of messages) seen.add(m.messageId)
  return <>
    {queued.map(row => <View key={row.messageId} style={{gap:6}}>
      {!!row.prompt && <Prompt text={row.prompt}/>}
      <Attachments input client={client} activity={client.inputs(row.messageId)}/>
      <Text style={[s.caption,{alignSelf:'flex-end'}]}>已排队</Text>
      {client.canDecide && <View style={[s.wrap,{justifyContent:'flex-end'}]}>
        {row.steer && <Action title="立即发送" press={()=>void client.queueAction(session!, row, '立即发送')}/>}
        <Action title="取回修改" press={()=>void client.queueAction(session!, row, '取回修改')}/>
        <Action title="撤回" press={()=>void client.queueAction(session!, row, '撤回')}/>
      </View>}
    </View>)}
    {history && [...client.confirmed].map(([turn, item]) => !history.rows.has(turn) && !seen.has(turn) &&
      <View key={turn} style={{gap:9}}>
        {!!item.text && <Prompt text={item.text}/>}
        <Attachments input client={client} activity={item.activity}/>
      </View>)}
    {client.local.messages.filter(m => m.key === id).map(m => {
      const transfer = client.transfers.get(m)
      const photos = m.draft.photos ?? []
      const percent = transfer ? Math.floor(100 * transfer.received / transfer.total) : 0
      return <View key={m.id} style={{gap:9,marginTop:12}}>
        {!!m.draft.text && <Prompt text={m.draft.text}/>}
        <Attachments input client={client} photos={photos}/>
        <View style={{alignItems:'flex-end',gap:4}}>
          {m.failure ? <>
            <Text style={[s.caption,{color:colors.amber}]}>{m.failure}</Text>
            {client.device?.access !== 'readOnly' && <View style={s.wrap}>
              {m.failedFile != null ? <>
                <Action title="重试" press={()=>client.retryFile(m,false)}/>
                <Action title="移除" press={()=>client.retryFile(m,true)}/>
              </> : <Action title={m.retryQueued ? '重新排队发送' : '重新发送'} press={()=>client.send(m.draft,session,m,m.mode)}/>}
              <Action title="放回输入框" press={()=>client.cancelUpload(m)}/>
            </View>}
          </> : transfer ? <>
            <Text style={s.caption}>正在上传 {transfer.index+1}/{photos.length} · {transfer.current?.name ?? '照片'} · {percent}%</Text>
            <View accessibilityRole="progressbar" accessibilityLabel="上传进度" accessibilityValue={{now:percent,min:0,max:100}}
              style={{width:'80%',height:4,borderRadius:2,backgroundColor:colors.line}}>
              <View style={{width:`${percent}%`,height:4,borderRadius:2,backgroundColor:colors.blue}}/>
            </View>
            <Action title="取消上传" press={()=>client.cancelUpload(m)}/>
          </> : client.local.unconfirmed?.includes(m.id) ?
            <Pressable style={s.tap} accessibilityRole="button" disabled={client.checking(m.id)||!client.online} onPress={()=>client.checkReceipt(m.id)}>
              <Text style={s.kicker}>{client.checking(m.id)?'正在核对…':'未确认，点按核对'}</Text>
            </Pressable> : m.sent ? <Text style={s.caption}>等待电脑确认</Text> : <>
            <Text style={s.caption}>{client.online?'等待发送':'连上电脑后发送'}</Text>
            <View style={s.wrap}>
              <Action title="取回修改" press={()=>client.restore(m)}/>
              <Action title="撤回" press={()=>client.edit(m)}/>
            </View>
          </>}
        </View>
      </View>
    })}
  </>
}
