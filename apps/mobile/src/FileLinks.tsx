import { createContext, useContext, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { Alert, Modal, Pressable, ScrollView, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import type { Client } from './client'
import { fileTarget, inlinePath, picturePaths } from './reading'
import { preview } from './storage'
import { entry, fetchAttachment, type Asset } from './attachments'
import { Gallery, PictureView, remotePicture, type Picture } from './Pictures'
import { CodeLines } from './Syntax'
import { colors } from './theme'
import { Icon, s } from './ui'

export const ContentClient=createContext<Client|undefined>(undefined)
const Links=createContext<{paths:Set<string>,open(path:string,line?:number):void,pictures:Picture[],names:string[]}|undefined>(undefined)
type Source={text:string,first:number,more:boolean,path:string,line?:number}
function SourceView({source,close}:{source:Source,close():void}){
  const scroll=useRef<ComponentRef<typeof ScrollView>>(null)
  return <Modal presentationStyle="fullScreen" onRequestClose={close}>
    <SafeAreaView style={s.root}>
      <View style={[s.row,{paddingHorizontal:10}]}>
        <Text style={[s.text,{flex:1}]} numberOfLines={2}>{source.path}</Text>
        <Pressable style={s.tap} accessibilityRole="button" accessibilityLabel="关闭预览" onPress={close}><Icon name="xmark"/></Pressable>
      </View>
      {(source.first>1||source.more)&&<Text style={s.caption}>仅显示部分内容</Text>}
      <ScrollView ref={scroll}>
        <ScrollView horizontal directionalLockEnabled>
          <CodeLines {...source} name={source.path.split('.').at(-1)!.toLowerCase()}
            locate={y=>requestAnimationFrame(()=>scroll.current?.scrollTo({y:Math.max(0,y-80),animated:false}))}/>
        </ScrollView>
      </ScrollView>
    </SafeAreaView>
  </Modal>
}
export function FileText({href,children,explicit}:{href:string,children:ReactNode,explicit?:boolean}){
  const links=useContext(Links)
  const target=fileTarget(href)
  if(!links || !target || !explicit && !links.paths.has(target.path))return <>{children}</>
  return <Text accessibilityRole="link" style={{color:colors.blue}} onPress={()=>links.open(target.path,target.line)}>{children}</Text>
}
export function BodyImage({path}:{path:string}){
  const links=useContext(Links)
  const index=links?.names.indexOf(path) ?? -1
  return links && index>=0 ? <PictureView pictures={links.pictures} index={index}/> : <Text style={s.caption}>{path}</Text>
}
export function FileLinks({text,children}:{text:string,children:ReactNode}){
  const client=useContext(ContentClient)
  const session=client?.selected
  const [paths,set]=useState(new Set<string>())
  const [source,show]=useState<Source>()
  const [gallery,select]=useState<Picture[]>()
  const keys=JSON.stringify(picturePaths(text))
  const names=useMemo<string[]>(()=>JSON.parse(keys),[keys])
  const pictures=useMemo(()=>names.map(path=>remotePicture(client!,session!,path)),[names,client,session])
  const candidates=JSON.stringify([...new Set([...(text.match(inlinePath)??[]),...Array.from(text.matchAll(/`([^`\n]+)`/g),m=>m[1])].flatMap(v=>{
    const t=fileTarget(v)
    return t?[t.path]:[]
  }))])
  useEffect(()=>{
    if(!client?.contentEnabled || !session || !client.online || candidates==='[]')return
    let active=true
    const timer=setTimeout(()=>void client.tool({kind:'paths',session,paths:JSON.parse(candidates)})
      .then(r=>{if(active)set(new Set(r.paths))}).catch(()=>{}),150)
    return ()=>{active=false;clearTimeout(timer)}
  },[client,client?.online,session,candidates])
  if(!client?.contentEnabled || !session)return <>{children}</>
  async function open(path:string,line?:number){
    try {
      const value=await client!.tool({kind:'preview',session:session!,path,line})
      if(client!.selected!==session)return
      if(!value.asset)return show({...value,path,line})
      const asset:Asset=value.asset
      const load=()=>fetchAttachment(client!,'preview',entry(client!.current!.deviceId,session!,0,asset),()=>{})
      if(/\.(png|jpe?g|gif|webp|heic)$/i.test(path))return select([remotePicture(client!,session!,path,false,asset)])
      if(!await preview().open(await load(),false))throw Error()
    } catch {
      Alert.alert('无法读取文件',path,[{text:'复制路径',onPress:()=>void preview().copyText(path)},{text:'关闭'}])
    }
  }
  return <Links.Provider value={{paths,open,pictures,names}}>
    {children}
    {source && <SourceView source={source} close={()=>show(undefined)}/>}
    {gallery && <Gallery pictures={gallery} start={0} close={()=>select(undefined)}/>}
  </Links.Provider>
}
