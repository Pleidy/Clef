import { useState } from 'react'
import { Alert, Pressable, ScrollView, Switch, Text, TextInput, View } from 'react-native'
import { KeyboardPadding, useDismissal } from './Motion'
import { localPreview, type ProxyTest } from './preview'
import { emptyProxy, globalProxy, saveGlobalProxy, validProxy, type ProxyEndpoint, type ServiceProxy } from './proxy'
import { Option, Sheet } from './Sheet'
import { colors } from './theme'
import { Icon, s, Tap } from './ui'

const card={backgroundColor:colors.surface,borderRadius:12}
const row=[s.row,{height:52,marginLeft:16,paddingRight:16}]
const divider={borderTopWidth:.5,borderTopColor:colors.line}
const value={flex:1,fontSize:15,color:colors.soft,textAlign:'right' as const,paddingVertical:0}
const protocols={http:'HTTP / HTTPS',socks5:'SOCKS5'}
const label=(p:ProxyEndpoint)=>p.protocol==='http'?'HTTP':'SOCKS5'

export function proxySummary(){
  const p=globalProxy()
  return p.enabled?label(p)+' · '+p.host+':'+p.port:'未启用'
}

export function serviceProxyLabel(service:ServiceProxy){
  if(service.proxyMode==='direct')return '直连'
  if(service.proxyMode==='custom' && service.customProxy)return '自定义 ('+label(service.customProxy)+')'
  return '跟随全局'+(globalProxy().enabled?' ('+label(globalProxy())+')':'')
}

function Fields({endpoint:p,edit,password,change,toggle}:{
  endpoint:ProxyEndpoint & {enabled?:boolean},edit(p:ProxyEndpoint):void,password?:string,change(value:string):void,toggle?(enabled:boolean):void
}){
  const [sheet,show]=useState(false)
  const compact=!toggle && {height:44}
  const stored=p.hasPassword && password===undefined
  return <>
    <View style={card}>
      {toggle && <View style={row}>
        <Text style={[s.text,{flex:1}]}>启用全局代理</Text>
        <Switch value={!!p.enabled} onValueChange={toggle} trackColor={{true:colors.green}}/>
      </View>}
      <Pressable style={[row,compact,toggle && divider]} onPress={()=>show(true)}>
        <Text style={s.text}>协议</Text><Text style={value}>{protocols[p.protocol]}</Text>
        <Icon name="chevron.right" size={13} color={colors.dim}/>
      </Pressable>
      <View style={[row,compact,divider]}>
        <Text style={s.text}>服务器</Text>
        <TextInput style={value} accessibilityLabel="代理服务器" placeholder="主机名或 IP" placeholderTextColor={colors.subtitle}
          autoCapitalize="none" autoCorrect={false} keyboardType="url" value={p.host} onChangeText={host=>edit({...p,host:host.trim()})}/>
      </View>
      <View style={[row,compact,divider]}>
        <Text style={s.text}>端口</Text>
        <TextInput style={value} accessibilityLabel="代理端口" placeholder="端口" placeholderTextColor={colors.subtitle}
          keyboardType="number-pad" value={p.port?String(p.port):''} onChangeText={port=>edit({...p,port:Number(port)})}/>
      </View>
    </View>
    {toggle && <Text style={[s.muted,{marginTop:16,marginBottom:8,marginLeft:10}]}>认证（可选）</Text>}
    <View style={card}>
      <View style={[row,compact,!toggle && divider]}>
        <Text style={s.text}>用户名</Text>
        <TextInput style={value} accessibilityLabel="代理用户名" placeholder="选填" placeholderTextColor={colors.subtitle}
          autoCapitalize="none" autoCorrect={false} value={p.username ?? ''} onChangeText={username=>edit({...p,username})}/>
      </View>
      <View style={[row,compact,divider]}>
        <Text style={s.text}>密码</Text>
        <TextInput style={value} accessibilityLabel="代理密码" placeholder={stored?'已存本机钥匙串':'选填'} placeholderTextColor={colors.subtitle}
          secureTextEntry autoCapitalize="none" autoCorrect={false} value={password ?? ''} onChangeText={change}/>
        {(stored || !!password) && <Pressable accessibilityLabel="清除密码" hitSlop={10} onPress={()=>change('')}>
          <Icon name="xmark.circle.fill" size={16} color={colors.dim}/>
        </Pressable>}
      </View>
    </View>
    {sheet && <Sheet title="协议" close={()=>show(false)}>
      {(['http','socks5'] as const).map(protocol=><Option key={protocol} title={protocols[protocol]}
        selected={p.protocol===protocol} onPress={()=>{edit({...p,protocol});show(false)}}/>)}
    </Sheet>}
  </>
}

export function ProxySettings({back}:{back():void}){
  const [proxy,set]=useState(globalProxy)
  const [password,change]=useState<string>()
  const [test,result]=useState<ProxyTest>()
  const [testing,wait]=useState(false)
  async function check(){
    wait(true)
    try{result(await localPreview.testProxy(proxy,password))}
    catch(e){result({ok:false,latencyMs:0,error:(e as Error).message})}
    finally{wait(false)}
  }
  async function save(){
    try{await saveGlobalProxy(proxy,password);back()}
    catch(e){Alert.alert('保存失败',(e as Error).message)}
  }
  const valid=validProxy(proxy)
  return <KeyboardPadding style={s.root}>
    <View style={[s.top,{paddingHorizontal:6}]}>
      <Tap style={s.navButton} accessibilityLabel="返回" onPress={back}><Icon name="chevron.left"/></Tap>
      <Text style={s.navTitle}>网络代理</Text>
      <Tap style={s.navButton} disabled={proxy.enabled && !valid} onPress={save}>
        <Text style={{fontSize:16,fontWeight:'600',color:proxy.enabled && !valid?colors.dim:colors.green}}>保存</Text>
      </Tap>
    </View>
    <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" contentContainerStyle={{paddingHorizontal:15,paddingBottom:16}}>
      <View style={[s.row,{marginVertical:18,gap:6}]}>
        <Icon name="checkmark.shield" size={16} color={colors.green}/>
        <Text style={[s.caption,{flex:1,color:colors.soft}]}>仅对 Clef 本机直连模型生效，不影响系统其他应用与局域网 Mac</Text>
      </View>
      <View style={[s.row,{marginHorizontal:10,marginBottom:9}]}>
        <Text style={[s.muted,{flex:1}]}>全局代理</Text>
        <Text style={s.caption}>支持 HTTP / HTTPS 与 SOCKS5</Text>
      </View>
      <Fields endpoint={proxy} edit={p=>{set({...proxy,...p});result(undefined)}} password={password}
        change={p=>{change(p);result(undefined)}} toggle={enabled=>set({...proxy,enabled})}/>
      <Pressable disabled={!valid || testing} style={[card,s.row,{marginTop:18,paddingHorizontal:16,minHeight:52}]} onPress={check}>
        <Icon name="waveform.path.ecg" size={18} color={colors.blue}/>
        <Text style={[s.text,{flex:1,color:colors.blue}]}>测试代理连通性</Text>
        <Text style={[s.muted,{maxWidth:'50%',color:testing?colors.muted:test?.ok?colors.green:colors.red}]}>
          {testing?'测试中…':test?.ok?'连接成功 · '+test.latencyMs+' ms':test?.error}
        </Text>
      </Pressable>
      <View style={[s.row,{alignItems:'flex-start',padding:12,gap:6}]}>
        <Icon name="lock" size={13} color={colors.muted}/>
        <Text style={[s.caption,{flex:1,lineHeight:20}]}>密码仅存本机钥匙串。{'\n'}每个模型服务可单独选择跟随全局、直连或自定义代理</Text>
      </View>
    </ScrollView>
  </KeyboardPadding>
}

export function ProxySheet({initial,secret,close,apply,settings}:{
  initial:ServiceProxy,secret?:string,close():void,apply(p:ServiceProxy,password?:string):void,settings():void
}){
  const {modal,dismiss}=useDismissal()
  const [mode,choose]=useState(initial.proxyMode ?? 'global')
  const [custom,edit]=useState(initial.customProxy ?? emptyProxy)
  const [password,change]=useState(secret)
  const choices={global:'跟随全局代理',direct:'直连（不使用代理）',custom:'自定义代理'}
  return <Sheet title="网络代理" modal={modal} close={close} disabled={mode==='custom' && !validProxy(custom)}
    done={()=>apply({proxyMode:mode,customProxy:mode==='custom'?custom:initial.customProxy},password)}>
    <View style={[card,{padding:8}]}>
      {(['global','direct','custom'] as const).map(key=>{
        const selected=mode===key
        return <Pressable key={key} style={[s.row,{padding:12,minHeight:52},key==='custom' && divider,
          selected && {borderRadius:10,backgroundColor:colors.selection}]} onPress={()=>choose(key)}>
          <View style={[s.col,{gap:4}]}>
            <Text style={[s.text,selected && {fontWeight:'600',color:colors.green}]}>{choices[key]}</Text>
            {key==='global' && <Text style={s.muted}>{proxySummary()}</Text>}
          </View>
          {selected && <Icon name="checkmark" color={colors.green}/>}
        </Pressable>
      })}
      {mode==='custom' && <Fields endpoint={custom} edit={edit} password={password} change={change}/>}
    </View>
    <Tap style={[s.row,{justifyContent:'center',height:64}]} onPress={()=>dismiss(()=>{close();settings()})}>
      <Text style={[s.text,{color:colors.blue}]}>全局代理设置</Text><Icon name="chevron.right" color={colors.blue} size={13}/>
    </Tap>
  </Sheet>
}
