import { haptic } from './haptic'
import { useEffect, useRef, useState } from 'react'
import { Linking, Switch, Text, TextInput, View } from 'react-native'
import { PhoneInsights, type Execution } from '@clef/contracts'
import type { Client } from './client'
import { effortLevels, modelProviders, modelSelection, providerDefault, selectModel } from './models'
import { PermissionChoices } from './PermissionChoices'
import { permissionLabel, type ApprovalMode } from './permissions'
import { routeName } from './tasks'
import { colors, shadow } from './theme'
import { EmptyState, Icon, s, Tap } from './ui'
import { Option } from './Sheet'

export function EffortSlider({levels,value,change}:{levels:string[],value?:string,change:(v:string)=>void}){
  const [width,measure]=useState(0)
  const index=value==null?Math.floor((levels.length-1)/2):Math.max(0,levels.indexOf(value))
  const track=Math.max(width-28,1)
  function step(next:string){
    if(next===value)return
    haptic('selection')
    change(next)
  }
  function select(x:number){
    if(!width)return
    const i=Math.max(0,Math.min(levels.length-1,Math.round((x-14)/track*(levels.length-1))))
    step(levels[i])
  }
  return <View style={{height:44,marginHorizontal:12,justifyContent:'center'}} accessibilityRole="adjustable" accessibilityLabel="思考强度"
    accessibilityValue={{min:0,max:levels.length-1,now:index,text:levels[index]}}
    accessibilityActions={[{name:'increment'},{name:'decrement'}]}
    onAccessibilityAction={e=>step(levels[Math.max(0,Math.min(levels.length-1,index+(e.nativeEvent.actionName==='increment'?1:-1)))])}
    onLayout={e=>measure(e.nativeEvent.layout.width)}
    onStartShouldSetResponder={()=>true} onResponderTerminationRequest={()=>false}
    onResponderGrant={e=>select(e.nativeEvent.locationX)} onResponderMove={e=>select(e.nativeEvent.locationX)}>
    <View pointerEvents="none" style={{height:5,borderRadius:4,marginHorizontal:14,backgroundColor:colors.line,justifyContent:'center'}}>
      <View style={{height:5,width:track*index/(levels.length-1),backgroundColor:colors.send,borderRadius:4}}/>
      {levels.map((l,i)=><View key={i} style={{position:'absolute',left:track*i/(levels.length-1)-4.5,height:9,width:9,borderRadius:4.5,backgroundColor:i<=index?colors.send:colors.dim}}/>)}
      <View style={{position:'absolute',left:track*index/(levels.length-1)-14,height:28,width:28,borderRadius:14,backgroundColor:colors.onPrimary,boxShadow:shadow.control}}/>
    </View>
  </View>
}

export function useMacModelPicker({ active, client, initial, close, dismiss, apply, session, onSwitchDirect }: {
  active:boolean, client:Client, session:boolean, initial?:Execution, dismiss(action:()=>void):void, close():void
  apply?(value:Execution, permission?:ApprovalMode):void, onSwitchDirect?():void
}) {
  const { catalog } = client.local
  const providers = modelProviders(catalog)
  const [draft, setDraft] = useState(initial)
  const [insights,update]=useState<PhoneInsights>()
  useEffect(()=>{
    if(!active)return
    if(!client.online||!client.supportsInsights){update(undefined);return}
    let live=true
    const load=()=>void client.tool({kind:'modelInsights'}).then(data=>{
      if(live)update(PhoneInsights.parse(data))
    }).catch(()=>{if(live)update(undefined)})
    load()
    const timer=setInterval(load,15*60000)
    return ()=>{live=false;clearInterval(timer)}
  },[active,client,client.online,client.supportsInsights])
  const [page, open] = useState<'执行端'|'模型'|'执行权限'>()
  const [permission, setPermission] = useState<ApprovalMode>()
  const [query, search] = useState('')
  const pending = draft ?? providerDefault(catalog, providers[0])
  const { route, model, execution } = modelSelection(catalog, pending ?? { routeId: '' })
  const id = execution.routeId
  const levels = effortLevels(model)
  const requested = useRef(new Set<string>())
  useEffect(() => {
    if (!active) return
    if (!client.online) { requested.current.clear(); return }
    if (id && !requested.current.has(id) && catalog.routes?.some(r=>r.id===id)) {
      requested.current.add(id)
      client.requestModels(id)
    }
  }, [active, client.online, client, id, catalog])
  if (!active) return null
  const filtered = (route?.models ?? []).filter(m =>
    [m.label, m.id, m.serviceName].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const loading = client.online && route && route.failed == null
  const retry = () => client.requestModels(id, true)
  const back = () => { open(undefined); search('') }
  const level = execution.effort ?? levels[0]
  const scores=insights?.board?.entries.filter(r=>r.model===model?.id&&r.effort===(level||'default'))
  const score=scores?.length===1?scores[0].score:undefined
  const health=insights?.status
  const platform=health?.products.find(p=>p.id===(id==='claude'?'claude_code':id))
  const fresh=health&&!health.paused&&Date.now()-health.generated<35*60000
  const status = !client.online ? '已离线，显示缓存的模型' : loading ? '正在刷新模型目录…' :
    route?.failed ? '模型目录刷新失败' : !route?.models?.length ? '暂无可用模型' : ''
  const emptyModels=!route?.models?.length && !loading
  const permissions=!!id && (!session || !!catalog.routes)
  const modelTitle = model?.serviceName ? model.serviceName + ' · ' + model.id :
    model?.label || execution.model || route?.defaultModel || (loading ? '正在读取…' : '选择模型')
  const children=page === '执行权限' ? <PermissionChoices execution={execution} session={session} close={back}
      change={mode=>{setPermission(mode);setDraft({...execution,permissionMode:mode});back()}}/> :
    page === '执行端' ? providers.length ? providers.map(key => <Option key={key} selected={key === id} title={routeName(catalog,key)}
      onPress={() => { if(key !== id) {setPermission(undefined);setDraft(key === initial?.routeId ? initial : providerDefault(catalog,key))} back() }}/>) :
      <EmptyState compact icon="terminal" title="暂无执行端"/> :
    page === '模型' ? <>
      <TextInput placeholderTextColor={colors.muted} style={s.input} autoCorrect={false} autoCapitalize="none" clearButtonMode="while-editing"
        placeholder="搜索模型或服务" value={query} onChangeText={search}/>
      {emptyModels ? <EmptyState compact icon="cube" title={status}/> :
        !!status && <Text style={[s.caption,{marginVertical:10}]}>{status}</Text>}
      {!filtered.length && !!route?.models?.length && <EmptyState compact icon="magnifyingglass" title="没有匹配的模型"/>}
      {filtered.map((m,i) => <View key={JSON.stringify([m.serviceId,m.id])}>
        {i === 0 || filtered[i-1].serviceId !== m.serviceId ? <Text style={[s.caption,{marginTop:18,marginBottom:6}]}>{m.serviceName || routeName(catalog,id)}</Text> : null}
        <Option title={m.serviceName ? m.id : m.label} selected={model === m} onPress={()=>{
          if (model !== m) setDraft(selectModel({...execution, effort:undefined},m,providerDefault(catalog,id)))
          back()
        }}/>
      </View>)}
      {client.online && !!id && <Option title="刷新模型" icon="arrow.clockwise" onPress={retry}/>}
    </> : <>
      <View style={s.group}>
      <Option next icon="terminal" title="执行端" detail={id ? routeName(catalog,id) : '暂无执行端'} onPress={()=>open('执行端')}/>
      <View style={s.line}/>
      <Option next icon="cube" title="模型" detail={modelTitle} onPress={()=>open('模型')}/>
      {emptyModels ? <EmptyState compact icon="cube" title={status}/> : !!status && <Text style={s.caption}>{status}</Text>}
      {score!=null&&<Text style={s.caption}>五轴参考分 {Math.round(score*10)/10} · {level||'default'} · <Text accessibilityRole="link" style={{color:colors.blue}}
        onPress={()=>void Linking.openURL('https://modeldial.com/leaderboard/coding')}>ModelDial ↗</Text></Text>}
      {platform&&fresh&&<Text style={s.caption}>官方{platform.stale?'已过期':platform.official==='operational'?'正常':platform.official==='unknown'?'未知':'异常'} · 群体实测{health.stale||Date.now()-health.observed>45*60000?'已过期':platform.full==null?(platform.calibrating?'校准中':'样本不足'):platform.full+'%'} · <Text
        accessibilityRole="link" style={{color:colors.blue}} onPress={()=>void Linking.openURL('https://modeldial.com/status')}>ModelDial ↗</Text></Text>}
      </View>
      {!!levels.length && <View style={s.group}>
        <View style={[s.option,{paddingHorizontal:7}]}><Icon name="speedometer" size={17}/>
          <Text style={[s.text,{flex:1}]}>思考强度</Text><Text style={[s.text,{color:colors.blue}]}>{level}</Text>
        </View>
        {levels.length > 1 && <>
          <EffortSlider levels={levels} value={level} change={effort=>setDraft({...execution,effort})}/>
          <View style={[s.row,{justifyContent:'space-between',flexWrap:'wrap',gap:4,marginBottom:15}]}>
            {levels.map(l=><Text key={l} accessibilityRole="button" accessibilityState={{selected:l===level}}
              onPress={()=>setDraft({...execution,effort:l})} style={{fontSize:12,paddingVertical:6,color:l===level ? colors.blue : colors.soft}}>{l}</Text>)}
          </View>
        </>}
      </View>}
      {(permissions || model?.fast) && <View style={s.group}>
        {permissions && <Option next icon="checkmark.shield" title="执行权限" detail={permissionLabel(execution.permissionMode)} onPress={()=>open('执行权限')}/>}
        {model?.fast && <>{permissions && <View style={s.line}/>}
        <View style={[s.option,{paddingHorizontal:7}]}><Icon name="bolt" size={17}/><Text style={[s.text,{flex:1}]}>快速模式</Text>
          <Switch trackColor={{true:colors.send}} accessibilityLabel="快速模式" value={!!execution.fast} onValueChange={fast => setDraft({...execution,fast})}/>
        </View></>}
      </View>}
      {(!!id || onSwitchDirect) && <View style={[s.row,{paddingHorizontal:7,justifyContent:'space-between',gap:4}]}>
        {!!id && <Tap style={[s.row,{gap:6,minHeight:44}]} onPress={()=>{setPermission(undefined);setDraft(providerDefault(catalog,id))}}>
          <Icon name="arrow.counterclockwise" size={15} color={colors.soft}/><Text style={[s.muted,{color:colors.soft}]}>恢复默认</Text>
        </Tap>}
        {onSwitchDirect && <Tap style={[s.row,{gap:6,minHeight:44}]} onPress={onSwitchDirect}>
          <Icon name="cloud" size={15} color={colors.blue}/><Text style={[s.muted,{color:colors.blue}]}>切换本机模型</Text>
        </Tap>}
        {client.online && !!id && <Tap style={[s.row,{gap:6,minHeight:44}]} onPress={retry}>
          <Icon name="arrow.clockwise" size={15} color={colors.blue}/><Text style={[s.muted,{color:colors.blue}]}>刷新模型</Text>
        </Tap>}
      </View>}
    </>
  return {
    title:page ?? '选择模型', close, back:page ? back : undefined, disabled:!id,
    done:page ? undefined : () => dismiss(()=>{close();apply?.(execution,permission)}),
    children
  }
}
