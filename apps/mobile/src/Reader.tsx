import { Children, isValidElement, useLayoutEffect, useEffect, useMemo, createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react'
import { FlashList, type FlashListRef } from '@shopify/flash-list'
import { ActivityIndicator, Animated, Text, useWindowDimensions, View } from 'react-native'
import type { ReadingPosition } from './reading'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { anchorOffset, composerInset, readingSpace, foldPosition, shouldFold } from './layout'
import { useEffects, useKeyboardInset } from './Motion'
import { colors, sizes } from './theme'
import { Glass, Icon, s, Tap } from './ui'

export type Bars = {top:number,bottom:number}
export const ReadingBars=createContext<Bars|undefined>(undefined)

export function Dock({children,top,measure}:{
  children:ReactNode,top:number,measure(height:number):void
}) {
  const safe=useSafeAreaInsets()
  const {height}=useWindowDimensions()
  const {keyboard,inset}=useKeyboardInset()
  const paddingBottom=composerInset(safe.bottom)
  const lift=Math.max(0,keyboard-paddingBottom)
  const bottom=inset.interpolate({
    inputRange:[paddingBottom,height],outputRange:[0,height-paddingBottom],extrapolateLeft:'clamp'
  })
  const [content,setContent]=useState(0)
  useLayoutEffect(()=>measure(content+lift),[content,lift,measure])
  return <Animated.View pointerEvents="box-none" onLayout={e=>setContent(e.nativeEvent.layout.height)}
    style={[s.dock,{bottom,maxHeight:height-top-lift,paddingBottom}]}>
    {children}
  </Animated.View>
}

type Reading = {
  choices:Map<string,boolean>
  busy:number
  checkStatus?():void
  following():boolean
  hold():void
  before():void
  correct(before:number,after:number):void
}
const ReadingContext=createContext<Reading|null>(null)
export function useStatusVisibility() {
  const reader=useContext(ReadingContext)!
  const bars=useContext(ReadingBars)
  const {height}=useWindowDimensions()
  const ref=useRef<React.ComponentRef<typeof View>>(null)
  const [visible,set]=useState(false)
  useLayoutEffect(()=>{
    reader.checkStatus=()=>{
      const rect=ref.current!.getBoundingClientRect()
      set(rect.bottom>(bars?.top ?? 0) && rect.top<height-(bars?.bottom ?? 0))
    }
    reader.checkStatus()
    return ()=>{ delete reader.checkStatus }
  },[reader,height,bars?.top,bars?.bottom])
  return {ref,visible}
}

export function useReadingModal(open:boolean) {
  const reader=useContext(ReadingContext)
  useLayoutEffect(()=>{
    if(!open || !reader)return
    reader.busy++
    return ()=>{reader.busy--}
  },[reader,open])
}

export function useRound(id:string,active:boolean,collapsible:boolean) {
  const reader=useContext(ReadingContext)!
  const result=useRef<React.ComponentRef<typeof View>>(null)
  const [finishing,finish]=useState(active)
  const [expanded,set]=useState(()=>reader.choices.get('proc/'+id) ?? active)
  const anchor=useRef<number|undefined>(undefined)
  useLayoutEffect(()=>{
    if(active){finish(true);return}
    if(!finishing)return
    if(!shouldFold(reader.following(),reader.busy>0,reader.choices.get('proc/'+id)===true)){
      reader.choices.set('proc/'+id,true)
      finish(false)
      set(true)
      return
    }
    if(!collapsible || !result.current)return
    reader.before()
    anchor.current=result.current.getBoundingClientRect().y
    finish(false)
    set(false)
  },[active,collapsible,reader,id,finishing])
  useLayoutEffect(()=>{
    if(expanded || anchor.current==null || !result.current)return
    const before=anchor.current
    anchor.current=undefined
    reader.correct(before,result.current.getBoundingClientRect().y)
  },[expanded,finishing,reader])
  return {result,heading:collapsible && !finishing,expanded:!collapsible || finishing || expanded,toggle(){
    reader.hold()
    reader.choices.set('proc/'+id,!expanded)
    set(!expanded)
  }}
}

const Hold = createContext(() => {})
export function useDisclosure(key?:string,initialOpen=false) {
  const reader=useContext(ReadingContext)
  const [open, set] = useState(()=>{
    if(key && reader){
      const saved=reader.choices.get(key)
      if(saved!==undefined)return saved
      if(initialOpen)reader.choices.set(key,true)
    }
    return initialOpen
  })
  const hold = useContext(Hold)
  return [open, () => {
    hold()
    if(key)reader?.choices.set(key,!open)
    set(!open)
  }] as const
}

// The timeline owns its position. A different session or computer always
// receives its own scroll state, even when titles are identical.
type Cell = {id:string, node:ReactNode, highlight?:Animated.Value}
const cellKey = (cell:Cell)=>cell.id
function cellBody({item}:{item:Cell}) {
  // Recycled cells must not carry local disclosure, media or selection state across messages.
  return <View key={item.id} style={{paddingBottom:12}}>{item.node}
    {item.highlight && <Animated.View pointerEvents="none" style={{position:'absolute',top:-4,bottom:8,left:-5,right:-5,
      borderWidth:1.5,borderColor:colors.green,borderRadius:12,opacity:item.highlight}}/>}
  </View>
}
export function Reader({ children, position, latest, jump, stream, bars, activeId, earlier, loading, onPullUpRefresh, refreshing }: {
  onPullUpRefresh?():void, refreshing?:boolean
  loading?:boolean
  earlier?:()=>void
  activeId?:string
  bars?:Bars
  stream?:import('./timeline').Timeline
  children: ReactNode, position: ReadingPosition, latest: string, jump?:string
}) {
  const {motion}=useEffects()
  const {top,bottom}=bars ?? {top:0,bottom:0}
  // Keep the scroll measurement for the next bar resize without rendering on every scroll.
  const required=useRef(0)
  const [retained,retain]=useState(0)
  const normalEnd=readingSpace(top,bottom).end
  const space=readingSpace(top,bottom,retained-top)
  function updateRetention(){
    retain(required.current>top+normalEnd ? required.current : 0)
  }
  const highlight=useMemo(()=>jump?new Animated.Value(0):undefined,[jump])
  const data = useMemo(()=>{
    const rows:Cell[]=[]
    Children.forEach(children,(node,index)=>{
      if(node==null || typeof node==='boolean')return
      const id=isValidElement(node)&&node.key!=null ? String(node.key) : 'ui/'+index
      rows.push({id,node,highlight:jump===id?highlight:undefined})
    })
    return rows
  },[children,jump,highlight])
  const scroll = useRef<FlashListRef<Cell>>(null)
  const destination=jump??position.anchor
  const target=destination==null?-1:data.findIndex(cell=>cell.id===destination)
  const scrollingUp=useRef(false)
  const following=useRef(!jump && position.offset==null)
  const restoring=useRef(!!jump || position.offset!=null)
  const ready=useRef(false)
  const frame=useRef<number|undefined>(undefined)
  const [pull,setPull]=useState(false)
  const [away,setAway]=useState(false)
  const [seen,setSeen]=useState(position.last??latest)
  const end=useRef(0)
  const offset=useRef(position.offset??0)
  const [loaded,markLoaded]=useState(false)
  const [padding,pad]=useState(0)
  const folding=useRef(false)
  useEffect(()=>()=>{ if(frame.current!=null)cancelAnimationFrame(frame.current) },[])
  const hold=useCallback(()=>{
    following.current=false
    restoring.current=false
    position.offset=offset.current
  },[position])
  const reader=useMemo<Reading>(()=>({
    choices:new Map(),busy:0,following:()=>following.current,hold,
    before(){
      folding.current=true
      if(frame.current!=null) cancelAnimationFrame(frame.current)
      frame.current=undefined
    },
    correct(before,after){
      const next=foldPosition(offset.current,before,after)
      if(next.padding)pad(n=>n+next.padding)
      scroll.current?.scrollToOffset({offset:next.offset,animated:false})
      requestAnimationFrame(()=>{folding.current=false})
    }
  }),[hold])
  const previous=useRef(activeId)
  useLayoutEffect(()=>{
    if(previous.current && previous.current!==activeId && (!following.current || reader.busy))reader.choices.set('proc/'+previous.current,true)
    if(activeId && previous.current!==activeId)pad(0)
    previous.current=activeId
  },[activeId,reader])
  function remember(y:number){
    offset.current=y
    if(!data.length||following.current||restoring.current)return
    position.offset=y
    required.current=y>0 ? Math.max(0,top+space.end-Math.max(0,end.current-y)) : 0
    updateRetention()
    const list=scroll.current
    let i=list?.getFirstVisibleIndex()??-1
    let layout=i>=0?list?.getLayout(i):undefined
    while(layout && layout.y+layout.height<=y && i+1<data.length) layout=list?.getLayout(++i)
    if(data[i]?.id==='older' && i+1<data.length)layout=list?.getLayout(++i)
    if(layout&&data[i]){
      position.anchor=data[i].id
      position.inset=y-layout.y
    }
    setAway(end.current-y>48)
  }
  function follow(animated?:boolean){
    scrollingUp.current=false
    required.current=0
    retain(0)
    following.current=true
    restoring.current=false
    position.offset=position.inset=position.anchor=undefined
    position.last=latest
    setSeen(latest)
    setAway(false)
    if(animated!=null)scroll.current?.scrollToEnd({animated:animated && motion})
  }
  function resize(){
    reader.checkStatus?.()
    if(following.current) return layout()
    // Keep the same top cell and inset as the keyboard or composer resizes.
    if(folding.current || restoring.current || !position.anchor) return
    const index=data.findIndex(cell=>cell.id===position.anchor)
    const top=index>=0 ? scroll.current?.getLayout(index)?.y : undefined
    if(top!=null){
      const y=top+(position.inset??0)
      if(Math.abs(y-offset.current)>0.5)scroll.current?.scrollToOffset({offset:y,animated:false})
    }
  }
  useLayoutEffect(()=>{updateRetention();layout()},[bottom,top])
  function layout(){
    if(folding.current||!data.length||!ready.current||!following.current||frame.current!=null)return
    frame.current=requestAnimationFrame(()=>{
      frame.current=undefined
      if(following.current)scroll.current?.scrollToEnd({animated:false})
    })
  }
  useEffect(()=>{
    if(!loaded||!data.length)return
    if(restoring.current){
      if(target<0 && (jump || loading))return
      restoring.current=false
      if(target>=0) {
        position.anchor=data[target].id
        if(jump){position.inset=0;position.offset=0}
        const inset=position.inset ?? 0
        void scroll.current?.scrollToIndex({index:target,viewOffset:anchorOffset(space.start,inset),animated:false}).then(()=>{
          // FlashList's index clamp excludes the footer. Restore the exact offset near the end.
          const layout=scroll.current?.getLayout(target)
          if(layout && !following.current){
            position.offset=layout.y+inset
            scroll.current?.scrollToOffset({offset:position.offset,animated:false})
            if(highlight)Animated.sequence([
              Animated.timing(highlight,{toValue:.7,duration:160,useNativeDriver:true}),
              Animated.timing(highlight,{toValue:0,delay:1450,duration:400,useNativeDriver:true})
            ]).start()
          }
        })
      } else scroll.current?.scrollToOffset({offset:position.offset??0,animated:false})
      setAway(true)
    }else if(following.current){
      position.last=latest
      setSeen(latest)
      layout()
    }
  },[loaded,latest,target,jump,position,data.length,loading])
  useLayoutEffect(()=>{if(!following.current)resize()},[latest,data.length])
  useEffect(()=>stream?.subscribe(()=>{
    if(!following.current)setSeen('')
  }),[stream])
  const unread=seen!==latest
  return <ReadingContext.Provider value={reader}><Hold.Provider value={hold}><ReadingBars.Provider value={bars}>
    <View style={{ flex: 1 }}>
      <FlashList ref={scroll} data={data} keyExtractor={cellKey} renderItem={cellBody}
        contentContainerStyle={{paddingHorizontal:12}}
        ListHeaderComponent={<View style={{height:space.start+padding}}/>}
        ListFooterComponent={<View style={{height:space.end}}/>}
        automaticallyAdjustsScrollIndicatorInsets={false} scrollIndicatorInsets={{top,bottom}}
        contentInsetAdjustmentBehavior="never" keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled" scrollEventThrottle={48} drawDistance={320}
        initialScrollIndex={target>=0?target:undefined}
        initialScrollIndexParams={{viewOffset:anchorOffset(space.start,jump?0:position.inset)}}
        maintainVisibleContentPosition={{disabled:true}}
        onLoad={()=>{ready.current=true;markLoaded(true)}}
        onScrollBeginDrag={()=>{scrollingUp.current=true;hold()}}
        onScroll={({nativeEvent:e})=>{
          reader.checkStatus?.()
          end.current=e.contentSize.height-e.layoutMeasurement.height
          if(onPullUpRefresh && scrollingUp.current)setPull(e.contentOffset.y-Math.max(0,end.current)>44)
          if(earlier && scrollingUp.current && e.contentOffset.y<=100 && e.contentOffset.y<offset.current){
            scrollingUp.current=false
            earlier?.()
          }
          remember(Math.max(0,e.contentOffset.y))
        }}
        onScrollEndDrag={({ nativeEvent: e }) => {
          scrollingUp.current=false
          if(onPullUpRefresh){
            setPull(false)
            if(e.contentOffset.y-Math.max(0,e.contentSize.height-e.layoutMeasurement.height)>44)onPullUpRefresh()
          }
          const target = e.targetContentOffset?.y ?? e.contentOffset.y
          if (e.contentSize.height - e.layoutMeasurement.height - target < 28) follow()
        }}
        onMomentumScrollEnd={({nativeEvent:e})=>{
          if(e.contentSize.height-e.layoutMeasurement.height-e.contentOffset.y<28)follow()
        }}
        onLayout={resize} onContentSizeChange={resize}/>
    </View>
    {onPullUpRefresh && (pull || refreshing) && <Glass style={{position:'absolute',bottom:bottom+18,alignSelf:'center',borderRadius:16}} radius={16} frosted>
      <View style={[s.row,{paddingHorizontal:13,height:32,gap:6}]}>
        {refreshing && <ActivityIndicator size="small" color={colors.muted} style={{transform:[{scale:.73}]}}/>}
        <Text style={s.caption}>{refreshing?'正在同步最新内容':'释放刷新'}</Text>
      </View>
    </Glass>}
    {away && <BottomArrow bottom={space.arrow} unread={unread} onPress={()=>follow(true)}/>}
  </ReadingBars.Provider></Hold.Provider></ReadingContext.Provider>
}

export function BottomArrow({unread,onPress,bottom=12}:{bottom?:number,unread:boolean,onPress():void}) {
  return <Glass style={{position:'absolute',right:sizes.margin,bottom,zIndex:3}}>
    <Tap accessibilityLabel={unread?'有新消息，回到底部':'回到底部'}
        onPress={onPress} style={s.navButton}>
        <Icon name="arrow.down" size={17}/>
        {unread && <View style={{position:'absolute',right:0,top:0,width:8,height:8,borderRadius:4,backgroundColor:colors.blue}}/>}
      </Tap>
  </Glass>
}
