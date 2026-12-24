import { stateLabel } from './session-list'
import { useRef, type ComponentProps, type ReactNode } from 'react'
import { Animated, useColorScheme, type StyleProp, type ViewStyle, Pressable, StyleSheet, Text, View, type ColorValue } from 'react-native'
import { SymbolView } from 'expo-symbols'
import { GlassView, isGlassEffectAPIAvailable, isLiquidGlassAvailable } from 'expo-glass-effect'
import { useEffects } from './Motion'
import { colors as c, sizes, shadow, light, dark } from './theme'

export const { ink, accent, amber: orange, muted } = c
export const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: c.page },
  content: { paddingHorizontal: 18, paddingBottom: 28, gap: 16 },
  chatContent: { paddingHorizontal: sizes.margin, paddingBottom: 16, gap: 12 },
  dock: { position:'absolute', bottom:0, left:0, right:0, zIndex:2, paddingHorizontal:sizes.margin },
  capsule: { flexDirection:'row', alignItems:'flex-end', gap:6, paddingVertical:5, paddingHorizontal:6, minHeight:sizes.capsule },
  field: { position:'absolute',bottom:10,left:0,right:0,padding:0, fontSize:16, lineHeight:24, color:ink },
  model: { alignSelf:'flex-start', flexDirection:'row', alignItems:'center', paddingLeft:sizes.modelInset, maxWidth:'100%', minHeight:sizes.model },
  send: {width:36,height:36,borderRadius:18,alignItems:'center',justifyContent:'center'},
  hero: { boxShadow:shadow.hero,width:60, height:60, borderRadius:16, marginBottom:20 },
  greeting: {fontSize:26,lineHeight:36,letterSpacing:-.65,marginLeft:12},
  modelName: { fontSize:13, lineHeight:19, color:c.soft, fontWeight:'500', flexShrink:1 },
  statusBar: { minHeight:52, justifyContent:'center', paddingHorizontal:14 },
  prompt: { alignSelf: 'flex-end', borderRadius: 20, backgroundColor: c.promptBackground,
    maxWidth:sizes.bubble, flexShrink:1, paddingVertical: 10, paddingHorizontal: 15 },
  promptText: { fontSize: 16, lineHeight: 25, color: c.promptInk },
  response: { fontSize: 17, lineHeight: 27, color: ink },
  responseTitle: { fontSize: 17, lineHeight: 27, fontWeight: '600', color: ink },
  h1:{fontSize:sizes.h1,lineHeight:30,fontWeight:'700'},
  h2:{fontSize:sizes.h2,lineHeight:27,fontWeight:'600'},
  block:{borderRadius:sizes.block, borderWidth:StyleSheet.hairlineWidth,borderColor:c.line,overflow:'hidden',backgroundColor:c.surface},
  file:{minHeight:52,borderWidth:StyleSheet.hairlineWidth,borderColor:c.line,backgroundColor:c.surface,borderRadius:sizes.file,paddingHorizontal:12,paddingVertical:6},
  fileName:{fontSize:14,lineHeight:20,fontWeight:'500',color:ink},
  table:{fontSize:14,lineHeight:21,color:ink},
  group:{backgroundColor:c.surface,borderRadius:20,paddingHorizontal:10,marginBottom:14},
  picture:{borderRadius:sizes.picture,alignItems:'center',justifyContent:'center',overflow:'hidden',backgroundColor:c.rail},
  draft:{height:sizes.draft,borderRadius:sizes.picture,backgroundColor:c.surface,justifyContent:'center',alignItems:'center'},
  draftRemove:{position:'absolute',top:-12,right:-10,width:44,height:44,alignItems:'center',justifyContent:'center'},
  morePictures:{position:'absolute',inset:0,backgroundColor:'rgba(0,0,0,.56)',alignItems:'center',justifyContent:'center'},
  activityRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 28 },
  time:{fontSize:12,lineHeight:18,color:c.muted,textAlign:'center'},
  drawerSubtitle: { fontSize:12,lineHeight:17,color:c.soft },
  drawerFilter: { flex:1,borderRadius:22 },
  drawer: {flex:1,backgroundColor:c.page,borderTopRightRadius:sizes.drawer,borderBottomRightRadius:sizes.drawer,paddingHorizontal:16,boxShadow:shadow.drawer},
  chatRow: {gap:3,borderRadius:16},
  drawerTitle: {fontSize:15.5,lineHeight:22,fontWeight:'500',color:ink},
  processTabs: {gap:4,padding:3,borderRadius:16,backgroundColor:c.rail,marginBottom:12},
  tab: {flex:1,minHeight:44,alignItems:'center',justifyContent:'center',borderRadius:13},
  tabPicked: {boxShadow:shadow.tab,backgroundColor:c.surface},
  step: { minHeight:56,gap:10,borderBottomWidth:StyleSheet.hairlineWidth,borderColor:c.line },
  decision: { flex:1,paddingHorizontal:8,backgroundColor:c.rail,borderRadius:14 },
  drawerLabel: { fontSize: 15, lineHeight: 21, color: ink },
  drawerAction: { minHeight: 44, gap: 9 },
  drawerTap: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  navButton: { width:sizes.tap, height:sizes.tap, alignItems:'center', justifyContent:'center' },
  floatingTop:{position:'absolute',top:0,left:0,right:0,zIndex:3,backgroundColor:c.page},
  navTitle:{fontSize:16,lineHeight:21,fontWeight:'600',color:ink,textAlign:'center'},
  project:{fontSize:12,lineHeight:17,color:c.muted,textAlign:'center'},
  top: { paddingHorizontal:sizes.margin, minHeight:sizes.nav, paddingVertical:4, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  col: { flex: 1, gap: 5 },
  heading: { fontSize: sizes.h1, fontWeight: '700', letterSpacing: -0.8, color: ink },
  title: { fontSize: sizes.h2, lineHeight: 26, fontWeight: '600', color: ink },
  text: { fontSize: sizes.body, lineHeight: 25, color: ink },
  mono: { fontFamily: 'Menlo', fontSize: 13, lineHeight: 20, color: ink },
  caption: { fontSize: sizes.small, lineHeight: 19, color: muted },
  kicker: { fontSize: sizes.small, lineHeight: 18, color: accent, fontWeight: '600', letterSpacing: 0 },
  panel: { backgroundColor: c.surface, borderRadius: 20, gap: 14, padding: 17 },
  inset: { padding: 13, backgroundColor: c.rail, gap: 6, borderRadius: 16 },
  circle: { width: 44, height: 44, borderRadius: 22, backgroundColor: c.active, alignItems: 'center', justifyContent: 'center' },
  action: { backgroundColor: c.send, paddingHorizontal: 16, minHeight: 48, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  label: { fontSize: 16, fontWeight: '600', color: c.surface },
  input: { paddingHorizontal: 14, paddingVertical: 13, backgroundColor: c.rail, fontSize: 16, borderRadius: 14, color: ink },
  line: { height: StyleSheet.hairlineWidth, backgroundColor: c.line },
  tap: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' },
  option: { minHeight: 58, gap: 11, flexDirection: 'row', alignItems: 'center' },
  muted: { color: muted, fontSize: 14, lineHeight: 21 },
  card: { padding: 16, gap: 14, borderRadius: 18, backgroundColor: c.rail },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: c.rail, borderRadius: 10,
    paddingHorizontal: 11, minHeight: 44 },
  wrap: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  notice: { marginHorizontal: 21, backgroundColor: c.active, borderRadius: 14, padding: 12, marginVertical: 8 },
})
export type SymbolName = ComponentProps<typeof SymbolView>['name']
export function Icon({ name, color = ink, size = 20 }: { name: SymbolName, color?: ColorValue, size?: number }) {
  return <SymbolView name={name} size={size} tintColor={color} weight="medium" />
}
const nativeGlass = isGlassEffectAPIAvailable() && isLiquidGlassAvailable()
export function Glass({children,radius=sizes.status,style}:{children:ReactNode,radius?:number,style?:StyleProp<ViewStyle>}) {
  const {glass}=useEffects()
  const scheme=useColorScheme()==='dark'?'dark':'light'
  const fill=[StyleSheet.absoluteFill,{borderRadius:radius}]
  return <View style={[{borderRadius:radius,boxShadow:shadow[scheme]},style]}>
    {glass && nativeGlass ? <GlassView pointerEvents="none" glassEffectStyle="regular" style={fill}/> :
      <View pointerEvents="none" style={[fill,{backgroundColor:c.glass}]}/>}
    {children}
  </View>
}

export function Fade({top=false}:{top?:boolean}) {
  const bg=(useColorScheme()==='dark'?dark:light).page
  const stops=top ? bg+', '+bg+'00' : bg+'00, '+bg+'b3 26%, '+bg+'f7 68%, '+bg
  return <View pointerEvents="none" style={[{position:'absolute',left:0,right:0,backgroundImage:'linear-gradient(to bottom, '+stops+')'},
    top ? {bottom:-sizes.fade,height:sizes.fade} : {top:-sizes.dockFade,bottom:0}]}/>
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
    style={[s.row,s.action,(quiet || danger || disabled) && {backgroundColor:c.rail}]}>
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
