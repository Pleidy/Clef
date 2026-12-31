import { stateLabel } from './session-list'
import { useRef, type ComponentProps, type ReactNode } from 'react'
import { Animated, useColorScheme, type StyleProp, type TextStyle, type ViewStyle, Pressable, StyleSheet, Text, View, type ColorValue } from 'react-native'
import { BlurView } from 'expo-blur'
import { SymbolView } from 'expo-symbols'
import { GlassView, isGlassEffectAPIAvailable, isLiquidGlassAvailable } from 'expo-glass-effect'
import { useEffects } from './Motion'
import { colors as c, sizes, shadow, light, dark } from './theme'

export const { ink, accent, amber: orange, muted } = c
const edge={outlineWidth:0.5,outlineColor:c.line}
const surface={...edge,backgroundColor:c.surface,borderRadius:sizes.card}
const digits={fontVariant:['tabular-nums']} satisfies TextStyle
export const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: c.page },
  content: { paddingHorizontal: 18, paddingBottom: 28, gap: 16 },
  chatContent: { paddingHorizontal: 12, paddingBottom: 16, gap: 12 },
  dock: { position:'absolute', bottom:0, left:0, right:0, zIndex:2, paddingHorizontal:0,backgroundColor:c.rail },
  capsule: { flexDirection:'row', alignItems:'center', gap:8, paddingVertical:7, paddingHorizontal:10, minHeight:sizes.capsule },
  modelBar: { height:32, paddingHorizontal:14, backgroundColor:c.rail, borderTopWidth:.5, borderColor:c.line },
  fieldBox: { flex:1, minHeight:40, maxHeight:104, backgroundColor:c.surface, borderRadius:6,
    justifyContent:'center', paddingHorizontal:10, paddingVertical:7 },
  field: { fontSize:16, lineHeight:22, paddingVertical:0, color:ink, minHeight:22, maxHeight:90 },
  model: { flexDirection:'row', alignItems:'center', maxWidth:'100%', height:32 },
  send: {width:36,height:36,borderRadius:18,alignItems:'center',justifyContent:'center'},
  hero: { boxShadow:shadow.surface,width:60, height:60, borderRadius:16, marginBottom:20 },
  greeting: {fontSize:26,lineHeight:36,letterSpacing:-.65,marginLeft:12},
  modelName: { fontSize:12.5, lineHeight:18, color:muted, flexShrink:1 },
  statusBar: { minHeight:52, justifyContent:'center', paddingHorizontal:12 },
  prompt: { alignSelf: 'flex-end', borderRadius:5, backgroundColor: c.promptBackground,
    paddingVertical: 9, paddingHorizontal: 12 },
  search: {height:36,marginHorizontal:16,marginVertical:6,paddingHorizontal:12,backgroundColor:c.surface,borderRadius:6,color:ink,fontSize:16},
  searchHint: {position:'absolute',left:28,right:28,top:6,height:36,flexDirection:'row',gap:6,alignItems:'center',justifyContent:'center'},
  listRow: {height:56,flexDirection:'row',alignItems:'center',gap:13,paddingHorizontal:16,backgroundColor:c.surface},
  rowLine: {position:'absolute',top:0,left:67,right:0,height:.5,backgroundColor:c.line},
  badge: {fontSize:11,lineHeight:16,paddingHorizontal:5,borderRadius:3,overflow:'hidden',backgroundColor:c.badge,color:c.badgeInk},
  promptText: { fontSize: 16, lineHeight: 25, color: c.promptInk },
  response: { fontSize: 16, lineHeight: 24, color: ink },
  responseTitle: { fontSize: 17, lineHeight: 27, fontWeight: '600', color: ink },
  h1:{fontSize:sizes.h1,lineHeight:30,fontWeight:'700'},
  h2:{fontSize:sizes.h2,lineHeight:27,fontWeight:'600'},
  block:{borderRadius:sizes.block, borderWidth:0.5,borderColor:c.line,overflow:'hidden',backgroundColor:c.surface},
  file:{minHeight:52,borderWidth:0.5,borderColor:c.line,backgroundColor:c.surface,borderRadius:sizes.file,paddingHorizontal:12,paddingVertical:6},
  fileName:{fontSize:14,lineHeight:20,fontWeight:'500',color:ink},
  table:{fontSize:14,lineHeight:21,color:ink},
  group:{...surface,paddingHorizontal:10,marginBottom:14},
  picture:{borderRadius:sizes.picture,alignItems:'center',justifyContent:'center',overflow:'hidden',backgroundColor:c.rail},
  draft:{height:sizes.draft,borderRadius:sizes.picture,backgroundColor:c.surface,justifyContent:'center',alignItems:'center'},
  draftRemove:{position:'absolute',top:-12,right:-10,width:44,height:44,alignItems:'center',justifyContent:'center'},
  morePictures:{position:'absolute',inset:0,backgroundColor:'rgba(0,0,0,.56)',alignItems:'center',justifyContent:'center'},
  activityRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 28 },
  time:{...digits,fontSize:12,lineHeight:18,color:c.muted,textAlign:'center'},
  drawerSubtitle: { fontSize:12,lineHeight:17,color:c.soft },
  drawerFilter: { flex:1,borderRadius:22 },
  drawer: {...edge,flex:1,backgroundColor:c.page,borderTopRightRadius:sizes.drawer,borderBottomRightRadius:sizes.drawer,paddingHorizontal:16,boxShadow:shadow.drawer},
  chatRow: {gap:3,borderRadius:16},
  drawerTitle: {fontSize:15.5,lineHeight:22,fontWeight:'500',color:ink},
  summary: { fontSize:15,lineHeight:22,color:muted },
  decision: { flex:1,minHeight:40,paddingHorizontal:6,backgroundColor:c.decision,borderRadius:6 },
  decisionText: { fontSize:15,lineHeight:21,fontWeight:'500',color:c.soft },
  drawerLabel: { fontSize: 15, lineHeight: 21, color: ink },
  drawerAction: { minHeight: 44, gap: 9 },
  drawerTap: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  navButton: { width:sizes.tap, height:sizes.tap, alignItems:'center', justifyContent:'center' },
  sheet:{...edge,backgroundColor:c.rail,borderTopLeftRadius:sizes.sheet,borderTopRightRadius:sizes.sheet,boxShadow:shadow.menu},
  menu:{...edge,backgroundColor:c.surface,borderRadius:sizes.card,boxShadow:shadow.menu},
  floatingTop:{position:'absolute',top:0,left:0,right:0,zIndex:3},
  navTitle:{fontSize:17,lineHeight:22,fontWeight:'600',color:ink,textAlign:'center'},
  project:{fontSize:11.5,lineHeight:15,color:muted,textAlign:'center'},
  top: { paddingHorizontal:sizes.margin, height:44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  col: { flex: 1, gap: 5 },
  heading: { fontSize: sizes.h1, fontWeight: '700', letterSpacing: -0.8, color: ink },
  title: { fontSize: sizes.h2, lineHeight: 26, fontWeight: '600', color: ink },
  text: { fontSize: sizes.body, lineHeight: 25, color: ink },
  mono: { fontFamily: 'Menlo', fontSize: 13, lineHeight: 20, color: ink },
  caption: { ...digits, fontSize: sizes.small, lineHeight: 19, color: muted },
  kicker: { ...digits, fontSize: sizes.small, lineHeight: 18, color: accent, fontWeight: '600', letterSpacing: 0 },
  panel: { ...surface, gap: 14, padding: 17 },
  inset: { padding: 13, backgroundColor: c.rail, gap: 6, borderRadius: 16 },
  circle: { width: 44, height: 44, borderRadius: 22, backgroundColor: c.active, alignItems: 'center', justifyContent: 'center' },
  primary:{boxShadow:shadow.control},
  action: { backgroundColor: c.send, paddingHorizontal: 16, minHeight: 42, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
  label: { fontSize: 16, fontWeight: '600', color: c.surface },
  input: { paddingHorizontal: 14, paddingVertical: 13, backgroundColor: c.rail, fontSize: 16, borderRadius: 14, color: ink },
  line: { height: StyleSheet.hairlineWidth, backgroundColor: c.line },
  tap: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' },
  option: { minHeight: 58, gap: 11, flexDirection: 'row', alignItems: 'center' },
  muted: { color: muted, fontSize: 14, lineHeight: 21 },
  card: { ...surface, padding: 16, gap: 14 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: c.rail, borderRadius: 10,
    paddingHorizontal: 11, minHeight: 44 },
  wrap: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  notice: { marginHorizontal: 21, backgroundColor: c.active, borderRadius: 14, padding: 12, marginVertical: 8 },
})
export type SymbolName = ComponentProps<typeof SymbolView>['name']
export function Icon({ name, color = ink, size = 20, weight = 'medium' }: {
  name: SymbolName, color?: ColorValue, size?: number, weight?: 'regular' | 'medium' | 'semibold'
}) {
  return <SymbolView name={name} size={size} tintColor={color} weight={weight} />
}
export function EmptyState({icon='tray',title,detail,action,compact}:{
  icon?:SymbolName,title:string,detail?:string,action?:ReactNode,compact?:boolean
}) {
  const size=compact?42:52
  return <View style={{width:'100%',alignItems:'center',justifyContent:'center',paddingHorizontal:32,paddingVertical:compact?36:84,gap:10}}>
    <View style={{width:size,height:size,borderRadius:size/2,backgroundColor:c.active,alignItems:'center',justifyContent:'center'}}>
      <Icon name={icon} size={compact?20:24} color={c.muted} weight="regular"/>
    </View>
    <Text accessibilityLiveRegion="polite" style={{fontSize:15,fontWeight:'500',color:c.secondary,textAlign:'center'}}>{title}</Text>
    {!!detail && <Text style={{fontSize:13,lineHeight:19,color:c.muted,textAlign:'center'}}>{detail}</Text>}
    {action}
  </View>
}
const nativeGlass = isGlassEffectAPIAvailable() && isLiquidGlassAvailable()
export function Glass({children,radius=sizes.status,style,frosted=false}:{children:ReactNode,radius?:number,style?:StyleProp<ViewStyle>,frosted?:boolean}) {
  const {glass}=useEffects()
  const scheme=useColorScheme()==='dark'?'dark':'light'
  const fill=[StyleSheet.absoluteFill,{borderRadius:radius}]
  return <View style={[{borderRadius:radius,boxShadow:shadow[scheme]},style]}>
    {glass && nativeGlass && !frosted ? <GlassView pointerEvents="none" glassEffectStyle="regular" style={fill}/> :
      <View pointerEvents="none" style={[fill,{overflow:'hidden'}]}>
        {glass && <BlurView tint="systemUltraThinMaterial" intensity={70} style={StyleSheet.absoluteFill}/>}
        <View style={[fill,{backgroundColor:glass?c.frost:c.glass,borderWidth:0.5,borderColor:frosted?c.shine:c.edge}]}/>
        <View style={[fill,{top:0.5,borderTopWidth:0.5,borderColor:c.shine}]}/>
      </View>}
    {children}
  </View>
}

export function Fade({top=false,capsule=false,paddingBottom=0}:{top?:boolean,capsule?:boolean,paddingBottom?:number}) {
  const bg=(useColorScheme()==='dark'?dark:light).page
  const {glass}=useEffects()
  // The capsule's own height bounds this ramp. 93% over the Dock's 55% gives 97%.
  if(capsule) return glass ? <View pointerEvents="none" style={[StyleSheet.absoluteFill,{
    left:-sizes.margin,right:-sizes.margin,backgroundImage:'linear-gradient(to bottom, '+bg+'00, '+bg+'ee)'
  }]}/> : null
  const tint=glass ? bg+(top?'dc':'8c') : bg
  return <View pointerEvents="none" style={StyleSheet.absoluteFill}>
    {top && glass && <BlurView tint="systemThinMaterial" intensity={55} style={StyleSheet.absoluteFill}/>}
    <View style={[StyleSheet.absoluteFill,glass ? {backgroundImage:top ?
      `linear-gradient(to bottom, ${bg}f5, ${tint})` :
      `linear-gradient(to top, ${bg}, ${bg} ${paddingBottom}px, ${tint} ${paddingBottom+sizes.fade}px, ${tint})`
    } : {backgroundColor:c.page}]}/>
    <View style={[{position:'absolute',left:0,right:0,backgroundImage:'linear-gradient(to '+(top?'bottom':'top')+', '+tint+', '+bg+'00)'},
      top ? {bottom:-sizes.fade,height:sizes.fade} : {top:-sizes.dockFade,height:sizes.dockFade}]}/>
  </View>
}

const AnimatedPressable=Animated.createAnimatedComponent(Pressable)
export function Tap({style,...props}:Omit<ComponentProps<typeof Pressable>,'style'> & {style?:StyleProp<ViewStyle>}) {
  const {motion}=useEffects()
  const scale=useRef(new Animated.Value(1)).current
  function press(down:boolean){
    Animated.timing(scale,{toValue:down ? .97 : 1,duration:down?90:150,useNativeDriver:true}).start()
  }
  return <AnimatedPressable accessibilityRole="button" {...props} onPressIn={()=>press(true)} onPressOut={()=>press(false)}
    style={[style,motion && {transform:[{scale}]}]}/>
}

export function Button({ title, onPress, disabled, quiet, danger, icon }: {
  title: string, onPress: () => void, disabled?: boolean, quiet?: boolean, danger?: boolean, icon?: SymbolName
}) {
  const color = disabled ? c.soft : danger ? c.red : quiet ? ink : c.onPrimary
  return <Tap accessibilityLabel={title} disabled={disabled} onPress={onPress}
    style={[s.row,s.action,quiet || danger || disabled ? {backgroundColor:c.rail} : s.primary]}>
    {icon && <Icon name={icon} color={color}/>}<Text style={[s.label, { color,flexShrink:1 }]}>{title}</Text>
  </Tap>
}
export function Status({ value }: { value: string }) {
  const waiting = value === 'waiting'
  const color = waiting ? orange : value === 'failed' ? c.red : value === 'succeeded' ? c.green : accent
  return <View style={[s.row, { backgroundColor: c.rail, borderRadius: 13, gap: 6, paddingHorizontal: 10, paddingVertical: 4 }]}>
    <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: color }}/>
    <Text style={{ color, fontSize: 13, fontWeight: '600' }}>{stateLabel(value)}</Text>
  </View>
}
