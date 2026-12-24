import { useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Image, Pressable, Text, useWindowDimensions, View } from 'react-native'
import { requireNativeModule } from 'expo'
import type { PhoneActivity } from '@clef/contracts'
import type { Client } from './client'
import { image } from './storage'
import type { Photo } from './tasks'
import { cached, discard, entry, fetchAttachment, type Asset } from './attachments'
import { colors } from './theme'
import { DocumentViewer } from './DocumentViewer'
import { canRead, distinctFiles, fileType, previewLimit, sizeLabel } from './documents'
import { Gallery, type Picture } from './Pictures'
import { isImage, turnAssets } from './reading'
import { useDisclosure } from './Reader'
import { messageActions, type MessageMenu } from './MessageTools'
import { Icon, s } from './ui'

const native = () => requireNativeModule<{
  open(uri: string, share: boolean): Promise<boolean>
}>('ClefPreview')

export function Attachments({ client, activity, body, photos, process = false, input = false, onMenu }: { onMenu?:MessageMenu, body?:string, client: Client, activity?: PhoneActivity, photos?: Photo[], input?: boolean, process?:boolean }) {
  const [open, toggle] = useDisclosure()
  const { width } = useWindowDimensions()
  const [gallery,showGallery]=useState<number>()
  const {assets,images,pictures}=useMemo(()=>{
    const source=photos?.map((p):Asset=>({name:p.name ?? '照片.'+p.extension,id:p.file,size:p.size,input:true})) ?? activity?.assets ?? []
    const assets=turnAssets(source,body??'',input?'input':process?'process':'result')
    const images=assets.filter(({asset})=>isImage(asset))
    const pictures:Picture[]=images.map(({asset,index})=>{
      if(photos)return {name:asset.name,load:async()=>image(photos[index]).uri}
      const full=entry(client.current!.deviceId,activity!.turnId,index,asset)
      return {name:asset.name,load:()=>fetchAttachment(client,activity!.subscriptionId,full,()=>{}),invalidate:()=>discard(full)}
    })
    return {assets,images,pictures}
  },[client,activity?.assets,activity?.subscriptionId,activity?.turnId,photos,input,body,process])
  if(photos)activity={type:'phone.activity',turnId:'',subscriptionId:'',steps:[],assets:[]}
  if(!activity)return null
  const documents = assets.filter(x => !isImage(x.asset))
  const files = input ? documents : distinctFiles(documents)
  if (!images.length && !files.length) return null
  const side = input && images.length === 1 ? 168 : images.length > 1 ? Math.min(126, Math.floor((width - 56) / (images.length === 2 ? 2 : 3))) : undefined
  const hidden = Math.max(0, images.length - 6)
  return <View style={{ gap: 8 }}>
    {gallery!=null && <Gallery pictures={pictures} start={gallery} close={()=>showGallery(undefined)}/>}
    {process && !!images.length && <><View style={s.line}/><Text style={s.text}>过程图片</Text></>}
    {!!images.length && <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: input ? 'flex-end' : 'flex-start' }}>
      {(open ? images : images.slice(0, 6)).map((item,i) =>
        <Attachment key={item.asset.id} client={client} {...item} onMenu={onMenu} activity={activity!} photo={photos?.[item.index]} side={side} view={()=>showGallery(i)}/>)}
    </View>}
    {process && !!files.length && <Text style={s.text}>过程文件</Text>}
    {!!files.length && <View>
      {files.map((item, i) => <View key={item.asset.id}>
        {i > 0 && <View style={[s.line, { marginLeft: 25 }]}/>}
        <Attachment client={client} {...item} onMenu={onMenu} activity={activity!} photo={photos?.[item.index]}/>
      </View>)}
    </View>}
    {hidden > 0 && <Pressable style={s.activityRow} hitSlop={8} accessibilityRole="button" onPress={toggle}>
      <Text style={s.caption}>{open ? '收起附件' : '另有 ' + hidden + ' 个附件'}</Text>
      <Icon name={open ? 'chevron.up' : 'chevron.down'} size={11} color={colors.muted}/>
    </Pressable>}
  </View>
}
function Attachment({ client, asset, index, activity, side, photo, view, onMenu }: {
  onMenu?:MessageMenu
  view?():void
  photo?: Photo,
  client: Client, asset: Asset, index: number, activity: PhoneActivity, side?: number
}) {
  const menu=onMenu ? messageActions(e=>onMenu('',e)) : {}
  const inline = isImage(asset)
  const { subscriptionId, turnId } = activity
  const device = client.current!.deviceId
  const [full, small] = useMemo(() => [entry(device, turnId, index, asset), entry(device, turnId, index, asset, true)],
    [device, turnId, index, asset])
  const local = photo && image(photo).uri
  const [uri, show] = useState(() => inline ? local ?? cached(small) ?? cached(full) : undefined)
  const [document, preview] = useState<string>()
  const [progress, update] = useState<number>()
  const [failed, fail] = useState(false)
  const [ratio, setRatio] = useState(asset.image ? asset.image.width / asset.image.height : 1)
  const { width, fontScale } = useWindowDimensions()
  const maxSide = Math.min(168, width - 36)
  const frameWidth = side ?? maxSide * Math.min(1, ratio)
  const alive = useRef(false)
  const busy = useRef(false)
  const valid = client.subscribed(subscriptionId)
  async function open(share: boolean, automatic = false) {
    if (busy.current || !alive.current) return
    busy.current = true
    fail(false)
    const target = automatic ? small : full
    try {
      if (!local && !cached(target)) update(0)
      const path = local ?? await fetchAttachment(client, subscriptionId, target, n => { if (alive.current) update(n) })
      if (!alive.current) return
      if (inline && (automatic || !uri)) show(path)
      if (!share && !automatic && canRead(asset.name) && asset.size <= previewLimit) preview(path)
      else if (!automatic && !await native().open(path, share)) throw Error('无法打开')
    } catch { if (alive.current) fail(true) }
    finally {
      busy.current = false
      if (alive.current) update(undefined)
    }
  }
  useEffect(() => {
    alive.current = true
    if (inline && !uri && valid && small.size <= 12 * 1024 * 1024) void open(false, true)
    return () => { alive.current = false }
  }, [asset.id, valid])
  const pending = progress != null
  const label = pending ? (progress ? progress + '%' : '加载中…') : failed ? '轻触重试' : '轻触预览'
  const alignSelf = asset.input ? 'flex-end' : 'flex-start'
  if (inline) return <View style={{alignSelf,width:frameWidth}}><Pressable accessibilityRole="button" accessibilityLabel={'查看全图，' + asset.name}
    {...menu} onPress={failed?()=>void open(false,true):view}
    style={{ alignSelf, width: frameWidth, minHeight:44, minWidth:44, aspectRatio: side ? 1 : ratio, backgroundColor: colors.rail, overflow: 'hidden',
      borderRadius: 11, justifyContent: 'center', alignItems: 'center' }}>
    {!!uri && <Image source={{ uri }} resizeMode={side ? 'cover' : 'contain'} style={{ width: '100%', height: '100%' }}
      onLoad={({ nativeEvent: { source } }) => { if (!asset.image && source.width && source.height) setRatio(source.width / source.height) }}
      onError={() => {
        for (const item of [small, full]) if (cached(item) === uri) discard(item)
        show(undefined)
        fail(true)
      }}/>}
    {(!uri || pending || failed) && <View style={[s.row, { position: 'absolute', paddingHorizontal: 8, paddingVertical: 4,
      borderRadius: 15, backgroundColor: uri ? colors.surface : 'transparent', gap: 4 }]}>
      {pending ? <ActivityIndicator size="small" color={colors.muted}/> : <Icon name={failed ? 'arrow.clockwise' : 'photo'} size={16} color={colors.muted}/>}
      {frameWidth >= 100 && <Text style={s.caption}>{!uri && !valid && !pending ? '等待连接' : label}</Text>}
    </View>}
  </Pressable>
  </View>
  const ext = fileType(asset.name)
  const spreadsheet = ['xlsx', 'xls', 'csv'].includes(ext)
  return <View style={[s.row, { gap: 4 }]}>
    <Pressable {...menu} disabled={pending} onPress={() => void open(false)} accessibilityLabel={'预览' + asset.name}
      accessibilityRole="button" style={[s.row, { flex: 1, minHeight: 44, gap: 8 }]}>
      <Icon name={spreadsheet ? 'tablecells' : 'doc.text'} size={16}
        color={spreadsheet ? colors.green : colors.muted}/>
      <Text numberOfLines={fontScale>1?2:1} ellipsizeMode="middle" style={[s.response, { flex: 1,color:asset.input?colors.ink:colors.blue }]}>{asset.name}</Text>
      <Text style={[s.caption, failed && { color: colors.red }]}>{pending || failed ? label : sizeLabel(asset.size)}</Text>
    </Pressable>
    <Pressable accessibilityLabel={'保存或分享' + asset.name} accessibilityRole="button" disabled={pending}
      style={[s.tap, { minWidth: 44, minHeight: 44 }]} hitSlop={{ left: 3, right: 6 }} onPress={() => void open(true)}>
      <Icon name="square.and.arrow.up" color={colors.muted} size={15}/>
    </Pressable>
    {document && <DocumentViewer name={asset.name} uri={document} size={asset.size} close={() => preview(undefined)}/>}
  </View>
}
