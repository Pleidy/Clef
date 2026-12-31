import { useState } from 'react'
import { Gallery, type Picture } from './Pictures'
import { Image, Pressable, Text, useWindowDimensions, View } from 'react-native'
import { pendingTitle, type Client } from './client'
import { Attachments, photoAsset } from './Activity'
import { isImage } from './reading'
import { Prompt } from './MessageTools'
import { image, preview } from './storage'
import { isVideo, sizeLabel } from './documents'
import type { Message, Photo, Session } from './tasks'
import { draftRow } from './layout'
import { Sent } from './Motion'
import { colors, sizes } from './theme'
import { anchorAt, MenuItem, Sheet, type Anchor } from './Sheet'
import { Icon, s, Tap } from './ui'

const isPhoto=(photo:Photo)=>isImage(photoAsset(photo))
export function DraftFiles({photos,remove,client,available}:{
  photos:Photo[],remove?(photo:Photo):void,client:Client,available:number
}) {
  const [all,showAll]=useState(false)
  const [gallery,show]=useState<{pictures:Picture[],start:number}>()
  const {fontScale}=useWindowDimensions()
  const widths=photos.map(p=>isPhoto(p)?sizes.draft:sizes.document)
  const {visible,extra}=draftRow(widths,available)
  function tile(photo:Photo,i:number,list=false) {
    const name=photo.name ?? '照片.'+photo.extension
    const uri=image(photo).uri
    async function open(){
      if(isPhoto(photo)){
        const images=photos.filter(isPhoto)
        show({start:images.indexOf(photo),pictures:images.map(p=>({name:p.name??'照片.'+p.extension,load:async()=>image(p).uri}))})
      }else if(!await preview().open(uri,false))client.issue('无法预览此文件。')
    }
    return <View key={photo.file} style={list?s.row:{width:widths[i]}}>
      <Tap accessibilityLabel={'预览'+name} onPress={open}
        style={[s.row,s.draft,list?{flex:1,justifyContent:'flex-start'}:{gap:6,paddingHorizontal:isPhoto(photo)?0:8}]}>
        {isPhoto(photo) ? <Image source={{uri}} style={[s.draft,{width:sizes.draft}]}/> : <Icon name={isVideo(name)?"play.circle.fill":"doc.text"} size={18}/>}
        {(list || !isPhoto(photo)) && <View style={{flex:1}}>
          <Text numberOfLines={list||fontScale>1?2:1} ellipsizeMode="middle" style={s.fileName}>{name}</Text>
          <Text style={s.caption}>{sizeLabel(photo.size)}</Text>
        </View>}
      </Tap>
      {remove && <Tap accessibilityLabel={'移除'+name} style={list?s.tap:s.draftRemove} onPress={()=>remove(photo)}>
        <View style={{backgroundColor:colors.surface,borderRadius:12}}><Icon name="xmark.circle.fill" size={20} color={colors.soft}/></View>
      </Tap>}
    </View>
  }
  const viewer=gallery && <Gallery {...gallery} close={()=>show(undefined)}/>
  return <View style={[s.row,{gap:sizes.draftGap,marginBottom:12}]}>
    {photos.slice(0,visible).map((photo,i)=>tile(photo,i))}
    {extra>0 && <Tap style={[s.draft,{width:sizes.draft}]} onPress={()=>showAll(true)}
      accessibilityLabel={'查看全部附件，另有'+extra+'个'}><Text style={s.text}>+{extra}</Text></Tap>}
    {all ? <Sheet title={'附件 · '+photos.length} close={()=>showAll(false)}>
      <View style={{gap:8}}>{photos.map((photo,i)=>tile(photo,i,true))}</View>
      {viewer}
    </Sheet> : viewer}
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
  const control = client.device?.access !== 'readOnly'
  const upload = !m.failure && transfer?.current && (isPhoto(transfer.current) || isVideo(transfer.current.name ?? '')) ? {
    index:transfer.index, percent:transfer.currentPercent, cancel:control ? ()=>client.cancelUpload(m) : undefined,
  } : undefined
  const percent = transfer?.total ? Math.floor(100 * transfer.received / transfer.total) : 0
  const unconfirmed = client.local.unconfirmed?.includes(m.id)
  const label = m.failure ? '未送达' : transfer ? '上传中 ' + percent + '% · 取消' :
    unconfirmed ? client.checking(m.id) ? '正在核对…' : '未确认，点按核对' : !client.online || client.checking(m.id) ? '等待电脑确认' : '发送中'
  const awaitingReceipt = !transfer && !m.failure && !unconfirmed && client.online && !client.checking(m.id) &&
    m.sent && !!m.draft.photos?.length
  const clickable = m.failure || transfer ? control : unconfirmed && client.online && !client.checking(m.id)
  function choose(fn:()=>void) { open(undefined); fn() }
  return <Sent><View style={{gap:8,marginTop:session?12:0}}>
    <Attachments input client={client} photos={m.draft.photos ?? []} upload={upload}/>
    {!!m.draft.text && <Prompt id={m.id} text={m.draft.text}/>}
    {awaitingReceipt && <Text style={[s.caption,{alignSelf:'flex-end'}]}>等待电脑确认</Text>}
    {!upload && !awaitingReceipt && <Pressable accessibilityRole={clickable?'button':'text'} accessibilityLabel={transfer && !m.failure ?
      '上传中 '+percent+'%，'+(transfer.current?.name ?? '附件')+'，取消上传' : label}
      disabled={!clickable} hitSlop={12} style={{alignSelf:'flex-end',minWidth:44,minHeight:20,alignItems:'flex-end'}}
      onPress={e=>m.failure ? open(anchorAt(e)) : transfer ? client.cancelUpload(m) : client.checkReceipt(m.id)}>
      <Text style={[s.caption,{color:m.failure?colors.amber:clickable?colors.blue:colors.muted}]}>{label}</Text>
    </Pressable>}
    {menu && <Sheet anchor={menu} title="未送达" close={()=>open(undefined)}>
      <Text style={[s.caption,{padding:12}]}>{m.failure}</Text>
      <MenuItem title={m.failedFile!=null?'仅重试失败附件':m.retryQueued?'重新排队发送':'重试'} icon="arrow.clockwise" onPress={()=>choose(()=>
        m.failedFile != null ? client.retryFile(m,false) : client.send(m.draft,session,m,m.mode))}/>
      <MenuItem title={m.failedFile != null?'移除失败附件':'移除'} icon="trash" danger onPress={()=>choose(()=>
        m.failedFile != null ? client.retryFile(m,true) : client.edit(m))}/>
      <MenuItem title="放回输入框" icon="pencil" onPress={()=>choose(()=>client.cancelUpload(m))}/>
    </Sheet>}
  </View></Sent>
}

export function Outgoing({client, session, id}: {client:Client, session?:Session, id:string}) {
  const history = session && client.timeline
  const queued = history?.queue ?? []
  const seen = new Set(queued.map(m => m.messageId))
  for (const messages of history?.steers.values() ?? []) for (const m of messages) seen.add(m.messageId)
  return <>
    {(history || client.selected) && [...client.confirmed].map(([turn, item]) => !history?.rows.has(turn) && !seen.has(turn) &&
      <View key={turn} style={{gap:8}}>
        <Attachments input client={client} activity={item.activity}/>
        {!!item.text && <Prompt id={turn} text={item.text}/>}
      </View>)}
    {client.local.messages.filter(m => m.key === id && !waiting(client,m)).map(m =>
      <Delivery key={m.id} client={client} session={session} m={m}/>)}
  </>
}
