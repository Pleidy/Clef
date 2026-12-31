import { createContext, useContext, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { Alert, Modal, Pressable, ScrollView, Share, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import type { Client } from './client'
import { fileTarget, inlinePath, picturePaths, matchesPath } from './reading'
import { File, Paths } from 'expo-file-system'
import { randomId } from './crypto'
import { type Anchor, anchorAt, MenuItem, Sheet } from './Sheet'
import { useDismissal } from './Motion'
import { preview } from './storage'
import { entry, fetchAttachment, type Asset } from './attachments'
import { Gallery, PictureView, remotePicture, type Picture } from './Pictures'
import { CodeLines } from './Syntax'
import { colors } from './theme'
import { Icon, s } from './ui'

export const ContentClient=createContext<Client|undefined>(undefined)
export const AnswerAssets=createContext<import('@clef/contracts').PhoneActivity|undefined>(undefined)
const Links=createContext<{paths:Set<string>,open(path:string,line?:number):void,menu(path:string,anchor?:Anchor):void,pictures:Picture[],names:string[]}|undefined>(undefined)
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
export function MessageLink({path,children,press}:{path:string,children:ReactNode,press():void}){
  const links=useContext(Links)
  return <Text accessibilityRole="link" style={{color:colors.blue}} onPress={e=>{e.stopPropagation();press()}}
    onLongPress={e=>links?.menu(path,anchorAt(e))} accessibilityActions={[{name:'menu',label:'分享或复制路径'}]}
    onAccessibilityAction={()=>links?.menu(path)}>{children}</Text>
}
export function FileText({href,children,explicit}:{href:string,children:ReactNode,explicit?:boolean}){
  const links=useContext(Links)
  const target=fileTarget(href)
  const activity=useContext(AnswerAssets)
  if(!links || !target)return <>{children}</>
  const path=explicit || links.paths.has(target.path) ? target.path :
    activity?.assets.find(a=>a.purpose==='result' && matchesPath(a,target.path))?.path
  if(!path)return <>{children}</>
  return <MessageLink path={path} press={()=>links.open(path,target.line)}>{children}</MessageLink>
}
export function BodyImage({path}:{path:string}){
  const links=useContext(Links)
  const index=links?.names.indexOf(path) ?? -1
  return links && index>=0 ? <PictureView pictures={links.pictures} index={index}/> : <Text style={s.caption}>{path}</Text>
}
export function FileLinks({text,children}:{text:string,children:ReactNode}){
  const client=useContext(ContentClient)
  const session=client?.selected
  const activity=useContext(AnswerAssets)
  const [menu,setMenu]=useState<{path:string,anchor:Anchor}>()
  const {modal,dismiss}=useDismissal()
  const [paths,set]=useState(new Set<string>())
  const [source,show]=useState<Source>()
  const [gallery,select]=useState<Picture[]>()
  const keys=JSON.stringify(picturePaths(text))
  const names=useMemo<string[]>(()=>JSON.parse(keys),[keys])
  const pictures=useMemo(()=>names.map(path=>{
    const index=activity?.assets.findIndex(a=>!a.input && matchesPath(a,path)) ?? -1
    if(!activity || index<0)return remotePicture(client!,session!,path)
    const asset=activity.assets[index]
    return {path,name:asset.name,load:(small=false)=>fetchAttachment(client!,activity.subscriptionId,
      entry(client!.mediaKey,activity.turnId,index,asset,small),()=>{})}
  }),[names,client,session,activity])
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
  if(!client || !session)return <>{children}</>
  async function open(path:string,line?:number,share=false){
    try {
      if(share && /^(https?|clef):/i.test(path)){
        await Share.share({url:path})
        return
      }
      if(activity && (share || !client!.contentEnabled)){
        const index=activity.assets.findIndex(a=>!a.input && matchesPath(a,path))
        if(index>=0){
          const file=entry(client!.mediaKey,activity.turnId,index,activity.assets[index])
          const uri=await fetchAttachment(client!,activity.subscriptionId,file,()=>{})
          if(!await preview().open(uri,share))throw Error()
          return
        }
      }
      if(!client!.contentEnabled)throw Error()
      const value=await client!.tool({kind:'preview',session:session!,path,line})
      if(client!.selected!==session)return
      if(!value.asset){
        if(!share)return show({...value,path,line})
        if(value.more)throw Error()
        const file=new File(Paths.cache,'clef-'+randomId()+'-'+path.split('/').at(-1))
        file.writeSync(value.text)
        if(!await preview().open(file.uri,true))throw Error()
        return
      }
      const asset:Asset=value.asset
      const load=()=>fetchAttachment(client!,'preview',entry(client!.mediaKey,session!,0,asset),()=>{})
      if(!share && /\.(png|jpe?g|gif|webp|heic)$/i.test(path))return select([remotePicture(client!,session!,path,false,asset)])
      if(!await preview().open(await load(),share))throw Error()
    } catch {
      Alert.alert('无法读取文件',path,[{text:'复制路径',onPress:()=>void preview().copyText(path)},{text:'关闭'}])
    }
  }
  return <Links.Provider value={{paths,open,pictures,names,menu:(path,anchor={x:24,y:120})=>setMenu({path,anchor})}}>
    {children}
    {menu && <Sheet modal={modal} title="文件操作" anchor={menu.anchor} close={()=>setMenu(undefined)}>
      <MenuItem title="分享" icon="square.and.arrow.up" onPress={()=>dismiss(()=>{setMenu(undefined);void open(menu.path,undefined,true)})}/>
      <MenuItem title="复制路径" icon="doc.on.doc" onPress={()=>{setMenu(undefined);void preview().copyText(menu.path)}}/>
    </Sheet>}
    {source && <SourceView source={source} close={()=>show(undefined)}/>}
    {gallery && <Gallery pictures={gallery} start={0} close={()=>select(undefined)}/>}
  </Links.Provider>
}
