import { useEffect, useMemo, useRef, useState } from 'react'
import { type GestureResponderEvent, ActivityIndicator, Image, Pressable, Text, useWindowDimensions, View } from 'react-native'
import { requireNativeModule } from 'expo'
import type { PhoneActivity } from '@clef/contracts'
import type { Client } from './client'
import { cached, discard, entry, fetchAttachment, type Asset } from './attachments'
import { colors } from './theme'
import { DocumentViewer } from './DocumentViewer'
import { canRead, distinctFiles, fileType, previewLimit, sizeLabel } from './documents'
import { duration } from './reading'
import { Copy } from './MessageTools'
import { useDisclosure } from './Reader'
import { Icon, s } from './ui'

const native = () => requireNativeModule<{
  open(uri: string, share: boolean): Promise<boolean>
}>('ClefPreview')

export function ReplyFooter({ text, endedAt }: { text?: string, endedAt?: number }) {
  if (!text?.trim() && endedAt == null) return null
  const time = endedAt == null ? '' : new Date(endedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  return <View style={[s.row, { minHeight: 28, gap: 14, alignSelf: 'flex-start' }]}>
    {!!text?.trim() && <Copy text={text} label="复制回复"/>}
    {!!time && <Text style={[s.caption, { color: colors.muted, fontVariant: ['tabular-nums'] }]}>{time}</Text>}
  </View>
}

export function Attachments({ client, activity, input = false }: { client: Client, activity?: PhoneActivity, input?: boolean }) {
  const [open, toggle] = useDisclosure()
  const { width } = useWindowDimensions()
  if (!activity) return null
  const assets = activity.assets.map((asset, index) => ({ asset, index })).filter(x => x.asset.input === input)
  const images = assets.filter(x => isImage(x.asset))
  const files = distinctFiles(assets.filter(x => !isImage(x.asset)))
  if (!assets.length) return null
  const side = images.length > 1 ? Math.min(126, Math.floor((width - 50) / (images.length === 2 ? 2 : 3))) : undefined
  const hidden = Math.max(0, images.length - 6) + Math.max(0, files.length - 3)
  return <View style={{ gap: 7 }}>
    {!!images.length && <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, justifyContent: input ? 'flex-end' : 'flex-start' }}>
      {(open ? images : images.slice(0, 6)).map(item =>
        <Attachment key={item.asset.id} client={client} {...item} activity={activity} side={side}/>)}
    </View>}
    {!!files.length && <View style={{ backgroundColor: colors.rail, borderRadius: 12, paddingHorizontal: 10 }}>
      {(open ? files : files.slice(0, 3)).map((item, i) => <View key={item.asset.id}>
        {i > 0 && <View style={[s.line, { marginLeft: 25 }]}/>}
        <Attachment client={client} {...item} activity={activity}/>
      </View>)}
    </View>}
    {hidden > 0 && <Pressable style={s.activityRow} onPress={toggle}>
      <Text style={s.caption}>{open ? '收起附件' : '另有 ' + hidden + ' 个附件'}</Text>
      <Icon name={open ? 'chevron.up' : 'chevron.down'} size={11} color={colors.muted}/>
    </Pressable>}
  </View>
}
const isImage = (asset: Asset) => /\.(png|jpe?g|webp|heic|gif)$/i.test(asset.name)
function Attachment({ client, asset, index, activity, side }: {
  client: Client, asset: Asset, index: number, activity: PhoneActivity, side?: number
}) {
  const inline = isImage(asset)
  const { subscriptionId, turnId } = activity
  const device = client.current!.deviceId
  const [full, small] = useMemo(() => [entry(device, turnId, index, asset), entry(device, turnId, index, asset, true)],
    [device, turnId, index, asset])
  const [uri, show] = useState(() => inline ? cached(small) ?? cached(full) : undefined)
  const [document, preview] = useState<string>()
  const [progress, update] = useState<number>()
  const [failed, fail] = useState(false)
  const [ratio, setRatio] = useState(asset.image ? asset.image.width / asset.image.height : 1)
  const { width } = useWindowDimensions()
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
      if (!cached(target)) update(0)
      const path = await fetchAttachment(client, subscriptionId, target, n => { if (alive.current) update(n) })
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
  if (inline) return <Pressable accessibilityRole="button" accessibilityLabel={'查看全图，' + asset.name} accessibilityHint="长按保存或分享原图"
    disabled={pending} onPress={() => void open(false)} onLongPress={() => void open(true)}
    style={{ alignSelf, width: frameWidth, aspectRatio: side ? 1 : ratio, backgroundColor: colors.rail, overflow: 'hidden',
      borderRadius: 11, justifyContent: 'center', alignItems: 'center' }}>
    {!!uri && <Image source={{ uri }} resizeMode={side ? 'cover' : 'contain'} style={{ width: '100%', height: '100%' }}
      onLoad={({ nativeEvent: { source } }) => { if (!asset.image && source.width && source.height) setRatio(source.width / source.height) }}
      onError={() => {
        for (const item of [small, full]) if (cached(item) === uri) discard(item)
        show(undefined)
        fail(true)
      }}/>}
    {(!uri || pending || failed) && <View style={[s.row, { position: 'absolute', paddingHorizontal: 7, paddingVertical: 5,
      borderRadius: 15, backgroundColor: uri ? colors.surface : 'transparent', gap: 5 }]}>
      {pending ? <ActivityIndicator size="small" color={colors.soft}/> : <Icon name={failed ? 'arrow.clockwise' : 'photo'} size={16} color={colors.soft}/>}
      {frameWidth >= 100 && <Text style={s.caption}>{!uri && !valid && !pending ? '等待连接' : label}</Text>}
    </View>}
  </Pressable>
  const ext = fileType(asset.name)
  const spreadsheet = ['xlsx', 'xls', 'csv'].includes(ext)
  return <View style={[s.row, { gap: 5 }]}>
    <Pressable disabled={pending} onPress={() => void open(false)} accessibilityLabel={'预览' + asset.name}
      accessibilityRole="button" style={[s.row, { flex: 1, minHeight: 42, gap: 8 }]}>
      <Icon name={spreadsheet ? 'tablecells' : 'doc.text'} size={16}
        color={spreadsheet ? colors.green : colors.muted}/>
      <Text style={[s.response, { flex: 1, fontSize: 14, lineHeight: 20, fontWeight: '500' }]}
        numberOfLines={1} ellipsizeMode="middle">{asset.name}</Text>
      <Text style={[s.caption, { fontSize: 12 }, failed && { color: colors.red }]}>{pending || failed ? label : sizeLabel(asset.size)}</Text>
    </Pressable>
    <Pressable accessibilityLabel={'保存或分享' + asset.name} accessibilityRole="button" disabled={pending}
      style={[s.tap, { minWidth: 35, minHeight: 42 }]} hitSlop={{ left: 3, right: 6 }} onPress={() => void open(true)}>
      <Icon name="square.and.arrow.up" color={colors.muted} size={15}/>
    </Pressable>
    {document && <DocumentViewer name={asset.name} uri={document} size={asset.size} close={() => preview(undefined)}/>}
  </View>
}

export function Activity({ value, summary, passed, onMore }: { onMore?:(event:GestureResponderEvent)=>void, value: PhoneActivity, summary?: string, passed?: boolean }) {
  const [open, toggle] = useDisclosure()
  const [, refresh] = useState(0)
  const running = value.endedAt == null
  useEffect(() => {
    if (!running) return
    const id = setInterval(() => refresh(t => t + 1), 1000)
    return () => clearInterval(id)
  }, [running])
  const elapsed = value.startedAt && Math.max(0, Math.round(((value.endedAt ?? Date.now()) - value.startedAt) / 1000))
  const steps: PhoneActivity['steps'] = []
  for (const step of value.steps) {
    const last = steps.at(-1)
    if (open && last?.title === '思考摘要' && step.title === '思考摘要') {
      steps[steps.length - 1] = { ...last, state: step.state, detail: [last.detail, step.detail].filter(Boolean).join('\n\n') }
    } else steps.push(step)
  }
  const count = steps.filter(step => step.title !== '思考摘要').length
  const latest = running && steps.findLast(step => step.state === 'running' && step.title !== '思考摘要')
  const details = !!(steps.length || summary || passed)
  if (!running && !details && !elapsed) return null
  return <View style={{ gap: 6 }}>
    <View style={s.row}>
    <Pressable style={[s.activityRow, { minHeight: 32, flex:1 }]} accessibilityRole="button" accessibilityState={{ expanded: open }} disabled={!details} onPress={toggle}>
      <Icon name={running ? 'waveform' : 'clock'} size={15} color={colors.muted}/>
      <Text style={[s.muted, { flexShrink: 1 }]}>{running ? value.startedAt ? '处理中' : '排队中' : '用时'}{elapsed != null ? ' ' + duration(elapsed) : ''}{count ? ' · ' + count + ' 项操作' : ''}</Text>
      {details && <Icon name={open ? 'chevron.down' : 'chevron.right'} size={11} color={colors.muted}/>}
    </Pressable>
    {onMore && <Pressable style={s.drawerTap} onPress={onMore} accessibilityLabel="消息选项"><Icon name="ellipsis" size={16} color={colors.muted}/></Pressable>}
    </View>
    {!open && latest && <Text style={[s.caption, { paddingLeft: 22 }]} numberOfLines={1}>
      {latest.title}{latest.detail ? ' · ' + latest.detail : ''}
    </Text>}
    {open && passed && <Text style={s.caption}>检查通过</Text>}
    {open && !!summary && !value.steps.some(step => step.detail === summary) && <Text selectable style={s.muted}>{summary}</Text>}
    {open && steps.map(step => <View key={step.id} style={[s.row, { alignItems: 'flex-start', paddingLeft: 3 }]}>
      <Icon name={step.state === 'failed' ? 'exclamationmark.circle' : step.state === 'running' && running ? 'ellipsis' : 'checkmark'} size={14}
        color={step.state === 'failed' ? colors.red : colors.muted}/>
      <Text selectable style={[s.muted, { flex: 1 }]}>{step.title}{step.detail ? ' · ' + step.detail : ''}</Text>
    </View>)}
  </View>
}
