import { useState } from 'react'
import { Gallery, type Picture } from './Pictures'
import { Image, Pressable, Text, useWindowDimensions, View } from 'react-native'
import { pendingTitle, type Client } from './client'
import { Attachments } from './Activity'
import { Prompt } from './MessageTools'
import { image, preview } from './storage'
import { sizeLabel } from './documents'
import type { Message, Photo, Session } from './tasks'
import { colors } from './theme'
import { anchorAt, MenuItem, Sheet, type Anchor } from './Sheet'
import { Icon, s } from './ui'

export function DraftFile({ photo, photos, remove, client }: { photo: Photo, photos: Photo[], remove?():void, client:Client }) {
  const [gallery,show]=useState<{pictures:Picture[],start:number}>()
  const {fontScale}=useWindowDimensions()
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
        <Text numberOfLines={fontScale>1?2:1} ellipsizeMode="middle" style={s.text}>{name}</Text>
        <Text style={s.caption}>{sizeLabel(photo.size)}</Text>
      </View>
    </Pressable>
    {gallery && <Gallery {...gallery} close={()=>show(undefined)}/>}
    {remove && <Pressable accessibilityLabel={'移除' + name} accessibilityRole="button" style={s.tap} onPress={remove}>
      <Icon name="xmark.circle.fill"/>
    </Pressable>}
  </View>
}

export function Receipt({client,id}:{client:Client,id:string}) {
  return <Pressable accessibilityRole="button" style={s.tap} disabled={!client.online || client.checking(id)}
    onPress={()=>client.checkReceipt(id)}>
    <Text style={s.kicker}>{pendingTitle(client.local.pending[id])}{client.checking(id)?'正在核对…':'未确认，点按核对'}</Text>
  </Pressable>
}

export function waiting(client:Client, m:Message) {
  return !m.failure && !m.sent && !client.transfers.has(m) && !client.local.unconfirmed?.includes(m.id)
}

function Delivery({ client, m, session }: { client: Client, m: Message, session?: Session }) {
  const [menu, open] = useState<Anchor>()
  const transfer = client.transfers.get(m)
  const percent = transfer ? Math.floor(100 * transfer.received / transfer.total) : 0
  const unconfirmed = client.local.unconfirmed?.includes(m.id)
  const label = m.failure ? '未送达' : transfer ? '上传中 ' + percent + '% · 取消' :
    unconfirmed ? client.checking(m.id) ? '正在核对…' : '未确认，点按核对' : !client.online || client.checking(m.id) ? '等待电脑确认' : '发送中'
  const control = client.device?.access !== 'readOnly'
  const clickable = m.failure || transfer ? control : unconfirmed && client.online && !client.checking(m.id)
  function choose(fn:()=>void) { open(undefined); fn() }
  return <View style={{gap:4,marginTop:12}}>
    {!!m.draft.text && <Prompt text={m.draft.text}/>}
    <Attachments input client={client} photos={m.draft.photos ?? []}/>
    <Pressable accessibilityRole={clickable?'button':'text'} accessibilityLabel={transfer && !m.failure ?
      '上传中 '+percent+'%，'+(transfer.current?.name ?? '附件')+'，取消上传' : label}
      disabled={!clickable} hitSlop={12} style={{alignSelf:'flex-end',minWidth:44,minHeight:20,alignItems:'flex-end'}}
      onPress={e=>m.failure ? open(anchorAt(e)) : transfer ? client.cancelUpload(m) : client.checkReceipt(m.id)}>
      <Text style={[s.caption,{color:m.failure?colors.amber:clickable?colors.blue:colors.muted}]}>{label}</Text>
    </Pressable>
    {menu && <Sheet anchor={menu} title="未送达" close={()=>open(undefined)}>
      <Text style={[s.caption,{padding:12}]}>{m.failure}</Text>
      <MenuItem title={m.retryQueued?'重新排队发送':'重试'} icon="arrow.clockwise" onPress={()=>choose(()=>
        m.failedFile != null ? client.retryFile(m,false) : client.send(m.draft,session,m,m.mode))}/>
      <MenuItem title={m.failedFile != null?'移除失败附件':'移除'} icon="trash" danger onPress={()=>choose(()=>
        m.failedFile != null ? client.retryFile(m,true) : client.edit(m))}/>
      <MenuItem title="放回输入框" icon="pencil" onPress={()=>choose(()=>client.cancelUpload(m))}/>
    </Sheet>}
  </View>
}

export function Outgoing({client, session, id}: {client:Client, session?:Session, id:string}) {
  const history = session && client.timeline
  const queued = history?.queue ?? []
  const seen = new Set(queued.map(m => m.messageId))
  for (const messages of history?.steers.values() ?? []) for (const m of messages) seen.add(m.messageId)
  return <>
    {history && [...client.confirmed].map(([turn, item]) => !history.rows.has(turn) && !seen.has(turn) &&
      <View key={turn} style={{gap:8}}>
        {!!item.text && <Prompt text={item.text}/>}
        <Attachments input client={client} activity={item.activity}/>
      </View>)}
    {client.local.messages.filter(m => m.key === id && !waiting(client,m)).map(m =>
      <Delivery key={m.id} client={client} session={session} m={m}/>)}
  </>
}
