import { Children, isValidElement, useEffect, useMemo, createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react'
import { FlashList, type FlashListRef } from '@shopify/flash-list'
import { Pressable, View } from 'react-native'
import type { ReadingPosition } from './reading'
import { colors } from './theme'
import { Icon, s } from './ui'

const Hold = createContext(() => {})
export function useDisclosure() {
  const [open, set] = useState(false)
  const hold = useContext(Hold)
  return [open, () => { hold(); set(value => !value) }] as const
}

// The timeline owns its position. A different session or computer always
// receives its own scroll state, even when titles are identical.
type Cell = {id:string, node:ReactNode}
const cellKey = (cell:Cell)=>cell.id
function cellBody({item}:{item:Cell}) {
  // Recycled cells must not carry local disclosure, media or selection state across messages.
  return <View key={item.id} style={{paddingBottom:12}}>{item.node}</View>
}
export function Reader({ children, position, latest, jump, stream }: {
  stream?:import('./timeline').Timeline
  children: ReactNode, position: ReadingPosition, latest: string, jump?:string
}) {
  const data = useMemo(()=>{
    const rows:Cell[]=[]
    Children.forEach(children,(node,index)=>{
      if(node==null || typeof node==='boolean')return
      const id=isValidElement(node)&&node.key!=null ? String(node.key) : 'ui/'+index
      rows.push({id,node})
    })
    return rows
  },[children])
  const scroll = useRef<FlashListRef<Cell>>(null)
  const destination=jump??position.anchor
  const target=destination==null?-1:data.findIndex(cell=>cell.id===destination)
  const following=useRef(!jump && position.offset==null)
  const restoring=useRef(!!jump || position.offset!=null)
  const ready=useRef(false)
  const frame=useRef<number|undefined>(undefined)
  const [away,setAway]=useState(false)
  const [seen,setSeen]=useState(position.last??latest)
  const end=useRef(0)
  const offset=useRef(position.offset??0)
  const [loaded,markLoaded]=useState(false)
  useEffect(()=>()=>{ if(frame.current!=null)cancelAnimationFrame(frame.current) },[])
  const hold=useCallback(()=>{
    following.current=false
    restoring.current=false
    position.offset=offset.current
  },[position])
  function remember(y:number){
    offset.current=y
    if(!data.length||following.current||restoring.current)return
    position.offset=y
    const list=scroll.current
    const i=list?.getFirstVisibleIndex()??-1
    const layout=i>=0?list?.getLayout(i):undefined
    if(layout&&data[i]){
      position.anchor=data[i].id
      position.inset=y-layout.y
    }
    setAway(end.current-y>48)
  }
  function follow(animated?:boolean){
    following.current=true
    restoring.current=false
    position.offset=position.inset=position.anchor=undefined
    position.last=latest
    setSeen(latest)
    setAway(false)
    if(animated!=null)scroll.current?.scrollToEnd({animated})
  }
  function resize(){
    if(following.current) return layout()
    // Keep the same top cell and inset as the keyboard or composer resizes.
    if(restoring.current || !position.anchor) return
    const index=data.findIndex(cell=>cell.id===position.anchor)
    const top=index>=0 ? scroll.current?.getLayout(index)?.y : undefined
    if(top!=null)scroll.current?.scrollToOffset({offset:top+(position.inset??0),animated:false})
  }
  function layout(){
    if(!data.length||!ready.current||!following.current||frame.current!=null)return
    frame.current=requestAnimationFrame(()=>{
      frame.current=undefined
      if(following.current)scroll.current?.scrollToEnd({animated:false})
    })
  }
  useEffect(()=>{
    if(!loaded||!data.length)return
    if(restoring.current){
      if(target<0 && jump)return
      restoring.current=false
      if(target>=0) {
        position.anchor=data[target].id
        if(jump)position.inset=0
        void scroll.current?.scrollToIndex({index:target,viewOffset:-(position.inset??0),animated:false})
      } else scroll.current?.scrollToOffset({offset:position.offset??0,animated:false})
      setAway(true)
    }else if(following.current){
      position.last=latest
      setSeen(latest)
      layout()
    }
  },[loaded,latest,target,jump,position,data.length])
  useEffect(()=>stream?.subscribe(()=>{
    if(!following.current)setSeen('')
  }),[stream])
  const unread=seen!==latest
  return <Hold.Provider value={hold}>
    <View style={{ flex: 1 }}>
      <FlashList ref={scroll} data={data} keyExtractor={cellKey} renderItem={cellBody}
        contentContainerStyle={{paddingHorizontal:16,paddingTop:8}} keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled" scrollEventThrottle={48} drawDistance={320}
        initialScrollIndex={target>=0?target:undefined}
        maintainVisibleContentPosition={{animateAutoScrollToBottom:false}}
        onLoad={()=>{ready.current=true;markLoaded(true)}}
        onScrollBeginDrag={hold}
        onScroll={({nativeEvent:e})=>{
          end.current=e.contentSize.height-e.layoutMeasurement.height
          remember(Math.max(0,e.contentOffset.y))
        }}
        onScrollEndDrag={({ nativeEvent: e }) => {
          const target = e.targetContentOffset?.y ?? e.contentOffset.y
          if (e.contentSize.height - e.layoutMeasurement.height - target < 28) follow()
        }}
        onMomentumScrollEnd={({nativeEvent:e})=>{
          if(e.contentSize.height-e.layoutMeasurement.height-e.contentOffset.y<28)follow()
        }}
        onLayout={resize} onContentSizeChange={layout}/>
      {away && <BottomArrow unread={unread} onPress={()=>follow(true)}/>}
    </View>
  </Hold.Provider>
}

export function BottomArrow({unread,onPress}:{unread:boolean,onPress():void}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={unread?'有新消息，回到底部':'回到底部'}
        hitSlop={4} onPress={onPress}
        style={[s.circle,{position:'absolute',right:12,bottom:12,width:36,height:36,backgroundColor:colors.surface,
          borderWidth:1,borderColor:colors.line,boxShadow:'0 2px 10px rgba(0,0,0,0.09)'}]}>
        <Icon name="arrow.down" size={17}/>
        {unread && <View style={{position:'absolute',right:0,top:0,width:8,height:8,borderRadius:4,backgroundColor:colors.blue}}/>}
      </Pressable>
}
