import { useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, Text, useWindowDimensions, View } from 'react-native'
import { requireNativeModule } from 'expo'
import type { PhoneActivity } from '@clef/contracts'
import type { Client } from './client'
import { image } from './storage'
import type { Photo } from './tasks'
import { cached, discard, entry, fetchAttachment, type Asset } from './attachments'
import { colors, sizes } from './theme'
import { DocumentViewer } from './DocumentViewer'
import { isVideo, canRead, distinctFiles, previewLimit, sizeLabel } from './documents'
import { PercentRing } from './PercentRing'
import { PictureRow, type Picture, type PhotoUpload } from './Pictures'
import { isImage, turnAssets } from './reading'
import { fileIcon, messageActions, type MessageMenu } from './MessageTools'
import { Icon, s } from './ui'

const native = () => requireNativeModule<{
  open(uri: string, share: boolean): Promise<boolean>
}>('ClefPreview')

export const photoAsset = (p:Photo):Asset=>({name:p.name ?? '照片.'+p.extension,id:p.file,size:p.size,input:true})

export function Attachments({ client, activity, body, photos, input = false, onMenu, upload }: {
  onMenu?:MessageMenu, body?:string, client:Client, activity?:PhoneActivity, photos?:Photo[], input?:boolean, upload?:PhotoUpload
}) {
  const {assets,pictures,images}=useMemo(()=>{
    const source=photos?.map(photoAsset) ?? activity?.assets ?? []
    const assets=turnAssets(source,body??'',input?'input':'result')
    const images=assets.filter(({asset})=>isImage(asset))
    const pictures:Picture[]=images.map(({asset,index})=>{
      if(photos)return {name:asset.name,load:async()=>image(photos[index]).uri}
      const device=client.current!.deviceId
      const full=entry(device,activity!.turnId,index,asset)
      const thumb=entry(device,activity!.turnId,index,asset,true)
      const subscription=activity!.subscriptionId
      return {name:asset.name,ratio:asset.image && asset.image.width/asset.image.height,
        manual:thumb.size>12*1024*1024 && !cached(thumb) && !cached(full),
        load:async (small,progress)=>small && (cached(thumb) ?? cached(full)) || fetchAttachment(client,subscription,small?thumb:full,progress ?? (()=>{})),
        invalidate:small=>discard(small && cached(thumb)?thumb:full)}
    })
    return {assets,pictures,images}
  },[client,activity?.assets,activity?.subscriptionId,activity?.turnId,photos,photos?.length,input,body])
  if(!activity && !photos)return null
  const documents = assets.filter(x => !isImage(x.asset))
  const files = input ? documents : distinctFiles(documents)
  if (!pictures.length && !files.length) return null
  return <View style={{gap:8}}>
    {!!pictures.length && <PictureRow pictures={pictures} left={!input} onMenu={onMenu}
      upload={upload && {...upload,index:images.findIndex(item=>item.index===upload.index)}}/>}
    {files.map(item=><Attachment key={item.asset.id} client={client} {...item} onMenu={onMenu}
      activity={activity} photo={photos?.[item.index]} upload={upload?.index===item.index ? upload : undefined}/>)}
  </View>
}
function Attachment({ client, asset, index, activity, photo, onMenu, upload }: {
  upload?:PhotoUpload, onMenu?:MessageMenu, photo?:Photo,client: Client, asset: Asset, index: number, activity?: PhoneActivity
}) {
  const menu=onMenu ? messageActions(e=>onMenu('',e)) : {}
  const subscriptionId=activity?.subscriptionId ?? ''
  const full=entry(client.current!.deviceId,activity?.turnId ?? '',index,asset)
  const local=photo && image(photo).uri
  const [document, preview] = useState<string>()
  const [progress, update] = useState<number>()
  const [failed, fail] = useState(false)
  const {fontScale}=useWindowDimensions()
  const alive = useRef(false)
  const busy = useRef(false)
  async function open(share: boolean) {
    if (busy.current || !alive.current) return
    busy.current = true
    fail(false)
    try {
      if (!local && !cached(full)) update(0)
      const path = local ?? await fetchAttachment(client, subscriptionId, full, n => { if (alive.current) update(n) })
      if (!alive.current) return
      if (!share && canRead(asset.name) && asset.size <= previewLimit) preview(path)
      else if (!await native().open(path, share)) throw Error('无法打开')
    } catch { if (alive.current) fail(true) }
    finally {
      busy.current = false
      if (alive.current) update(undefined)
    }
  }
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [asset.id])
  const pending = progress != null
  const label = pending ? (progress ? progress + '%' : '加载中…') : failed ? '轻触重试' : sizeLabel(asset.size)
  return <View style={[s.row,s.file,{gap:4},asset.input && {alignSelf:'flex-end',width:'100%',maxWidth:sizes.bubble}]}>
    <Pressable {...menu} disabled={pending} onPress={() => void open(false)} accessibilityLabel={'预览' + asset.name}
      accessibilityRole="button" style={[s.row, { flex: 1, minHeight: 44, gap: 8 }]}>
      {upload ? <View accessible accessibilityRole="progressbar" accessibilityLabel={'正在上传'+asset.name}
        accessibilityValue={{min:0,max:100,now:upload.percent}}>
        <PercentRing diameter={34} color={colors.blue} track={colors.line} percent={upload.percent}/>
      </View> : <Icon name={isVideo(asset.name)?'play.circle.fill':fileIcon(asset.name)} size={17} color={colors.soft}/>}
      <View style={{flex:1}}>
        <Text numberOfLines={fontScale>1?3:2} ellipsizeMode="middle" style={s.fileName}>{asset.name}</Text>
        <Text style={[s.caption, failed && {color:colors.red}]}>{isVideo(asset.name)?'视频 · ':''}{label}</Text>
      </View>
    </Pressable>
    {upload?.cancel ? <Pressable accessibilityLabel="取消上传并放回输入框" accessibilityRole="button" style={s.tap} onPress={upload.cancel}>
      <Icon name="xmark.circle" color={colors.muted} size={18}/>
    </Pressable> : <Pressable accessibilityLabel={'保存或分享' + asset.name} accessibilityRole="button" disabled={pending}
      style={[s.tap, { minWidth: 44, minHeight: 44 }]} hitSlop={{ left: 3, right: 6 }} onPress={() => void open(true)}>
      <Icon name="square.and.arrow.up" color={colors.muted} size={15}/>
    </Pressable>}
    {document && <DocumentViewer name={asset.name} uri={document} size={asset.size} close={() => preview(undefined)}/>}
  </View>
}
