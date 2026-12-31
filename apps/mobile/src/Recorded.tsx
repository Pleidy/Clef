import { missingStart, missingHistory } from '../../../packages/provider-admin/src/turns.ts'
import { Component, memo, useMemo, useEffect, useRef, useState, type ReactNode } from 'react'
import { Text, View } from 'react-native'
import { PictureRow, remotePicture } from './Pictures'
import { FileLinks, FileText } from './FileLinks'
import { colors } from './theme'
import type { ExternalLive, ExternalTurn } from '@clef/contracts'
import type { Client } from './client'
import { externalTurn, timeDivider, withEarlierSteps } from './conversation'
import { routeName } from './tasks'
import { ThinkingBubble } from './Running'
import { BookmarkSource, Turn } from './MessageTools'
import { Process } from './Process'
import { Reader, type Bars } from './Reader'
import { type ReadingPosition, type TurnPage } from './reading'
import { RecordedPrompt } from './Steps'
import { Button, EmptyState, s } from './ui'

export class MessageBoundary extends Component<{text:string,children:ReactNode}> {
  override state={failed:false}
  static getDerivedStateFromError(){ return {failed:true} }
  override render(){ return this.state.failed ? <Text selectable style={s.response}>{this.props.text}</Text> : this.props.children }
}

type Props={
  revision?:string
  watched?:ReadonlySet<number>
  driver?:string
  onPullUpRefresh?():void, refreshing?:boolean
  loadingHistory?:boolean, pending?:boolean, title?:string, agent?(id:string):void, tasks?:ReactNode, bars?:Bars,position?:ReadingPosition,client:Client,session:string,turns:ExternalTurn[],live?:ExternalLive,children?:ReactNode,note?:string,
  more?():Promise<void>,process(turn:number,before:number):Promise<TurnPage|undefined>,
  replace(turn:ExternalTurn):void,onLink?(id:string,turn?:string):void
}

function Delivery({client,session,item}:{client:Client;session:string;item:NonNullable<ExternalTurn['deliveries']>[number]}) {
  const {pictures,links}=useMemo(()=>{
    const images=item.files.filter(path=>item.display!=='download' && /\.(png|jpe?g|gif|webp|heic)$/i.test(path))
    return {pictures:images.map(path=>remotePicture(client,session,path)),links:item.files.filter(p=>!images.includes(p))}
  },[client,session,item])
  return <View style={{gap:8}}>
    {!!item.caption && <Text selectable style={s.text}>{item.caption}</Text>}
    {!!pictures.length && <PictureRow left pictures={pictures}/>}
    {!!links.length && <FileLinks text=""><View style={{gap:8}}>{links.map((path,i)=>
      <Text style={s.text} key={i}><FileText explicit href={path.split('/').map(encodeURIComponent).join('/')}>{path.split('/').at(-1)}</FileText></Text>)}</View></FileLinks>}
  </View>
}

type RecordedProps=Pick<Props,'client'|'session'|'driver'|'agent'|'tasks'|'onLink'|'process'|'replace'|'revision'> & {
  defaultExpanded?:boolean
  running:boolean, startedAt?:number, turn:ExternalTurn, divider?:string|false, spaced:boolean, latest:boolean
}
const RecordedCell=memo(function RecordedCell({turn,running,startedAt,client,session,driver,agent,tasks,process,replace,onLink,divider,spaced,latest,defaultExpanded}:RecordedProps){
  async function earlier(indices:number[],display:Parameters<typeof withEarlierSteps>[3]){
    const {turn:loaded,missing}=await withEarlierSteps(turn,indices,process,display)
    if(loaded!==turn)replace(loaded)
    return missing
  }
  const missing=missingStart(turn)
  const follow=turn.followUp
  return <MessageBoundary text={turn.answer || turn.user || ''}>
    <BookmarkSource.Provider value={{sourceKind:'external',sourceSessionId:session,sourceTurnId:String(turn.number),
      sourceTitle:client.local.chats?.[session]?.name || client.summary.sessions.find(r=>r.session===session)?.title}}>
    <Turn divider={divider} spaced={spaced}>
      {missing && <Text style={s.caption}>{missingHistory}</Text>}
      {turn.cleared && <Text style={s.caption}>对话已清空</Text>}
      <RecordedPrompt id={String(turn.number)} text={turn.user} images={turn.images} client={client} session={session}/>
      <Process client={client} session={session} routeId={driver} turn={externalTurn(turn)} running={running && !follow?.blocked} startedAt={startedAt} onLink={onLink} agent={agent}
        historical={!latest} defaultExpanded={defaultExpanded}
        deliveries={turn.deliveries?.map(item=><Delivery key={item.index} client={client} session={session} item={item}/>)}
        earlier={turn.omittedProcess?earlier:undefined} tasks={tasks}/>
      {latest && follow?.blocked && turn.status==='completed' && <View style={{gap:10,borderWidth:0.5,borderColor:colors.line,borderRadius:14,padding:14}}>
        {!!follow.recap && <Text selectable style={s.caption}>{follow.recap}</Text>}
        <Text selectable style={[s.text,{fontWeight:'600'}]}>{follow.title}</Text>
        <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>{follow.options.map((label,i)=>
          <View key={i} style={{paddingHorizontal:10,paddingVertical:6,borderRadius:8,backgroundColor:colors.rail}}>
            <Text selectable style={s.text}>{label}</Text></View>)}</View>
        <Text style={s.caption}>待确认 · 请在 Claude 中选择</Text>
      </View>}
    </Turn>
    </BookmarkSource.Provider>
  </MessageBoundary>
},(a,b)=>a.turn===b.turn && a.running===b.running && a.startedAt===b.startedAt && a.revision===b.revision && a.tasks===b.tasks && a.divider===b.divider && a.spaced===b.spaced &&
  a.defaultExpanded===b.defaultExpanded && a.latest===b.latest && a.session===b.session && a.driver===b.driver && a.client===b.client && a.agent===b.agent && !a.turn.omittedProcess)

export function Recorded({client,loadingHistory,revision,driver,onPullUpRefresh,refreshing,pending,agent,tasks,session,bars,position:saved,turns,live,children,note,more,process,replace,onLink,watched}:Props) {
  const position=useRef<ReadingPosition>({}).current
  const [loading,load]=useState(false)
  const fetching=useRef(false)
  async function older(){
    if(!more || fetching.current || !client.online)return
    fetching.current=true
    load(true)
    try{await more()}finally{fetching.current=false;load(false)}
  }
  // Restore an older anchor without walking the entire archive on slow links.
  const restorePages=useRef(0)
  const jump=client.selected===session?client.jump:undefined
  const needsPage=!!more && !!turns.length && Number(jump ?? saved?.anchor)<turns[0].number && (!!jump || restorePages.current<4)
  useEffect(()=>{
    if(!needsPage || !client.online || fetching.current)return
    restorePages.current++
    void older()
  },[needsPage,turns[0]?.number,client.online])
  const last=turns.at(-1)
  const running=!pending && (last?.status==='running' || !!live?.active)
  const row=running && !last ? client.summary.sessions.find(r=>r.session===session) : undefined
  const provider=driver ?? row?.execution?.routeId ?? row?.provider
  const latest=[last?.number,last?.answer?.length,last?.processCount,last?.status].join('/')
  let previous:number|undefined
  const cells=turns.map((turn,i)=>{
    const at=turn.startedAt ?? turn.endedAt
    const divider=at!=null && timeDivider(at,previous)
    previous=turn.endedAt ?? at ?? previous
    return <RecordedCell revision={revision} driver={driver} key={turn.number} turn={turn} divider={divider} spaced={!!i} latest={turn===last}
      defaultExpanded={watched?.has(turn.number)}
      running={turn===last && running} startedAt={turn===last ? live?.startedAt : undefined}
      tasks={turn===last && !pending?tasks:undefined} client={client} session={session} agent={agent} onLink={onLink}
      process={process} replace={replace}/>
  })
  return <Reader key={jump} jump={jump} onPullUpRefresh={onPullUpRefresh} refreshing={refreshing} loading={loadingHistory || needsPage || loading} earlier={more?older:undefined} activeId={last?.status==='running'?String(last.number):undefined} bars={bars} position={saved ?? position} latest={latest}>
    {children}
    {more && <Button key="older" quiet title={loading?'加载中…':'加载更早对话'} disabled={loading||!client.online}
      onPress={older}/>}
    {cells}
    {note==='没有留下记录' ? <EmptyState key="note" compact icon="bubble.left" title={note}/> :
      !!note && <Text key="note" style={s.caption}>{note}</Text>}
    {running && !last && <ThinkingBubble key="running" route={driver}
      title={[provider && routeName(client.local.catalog,provider),row?.execution?.model].filter(Boolean).join(' · ')}
      label="正在处理" startedAt={live?.startedAt}/>}
  </Reader>
}
