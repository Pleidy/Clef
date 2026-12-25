import { missingStart, missingHistory } from '../../../packages/provider-admin/src/turns.ts'
import { Component, memo, useRef, useState, type ReactNode } from 'react'
import { Text } from 'react-native'
import type { ExternalLive, ExternalTurn } from '@clef/contracts'
import type { Client } from './client'
import { externalTurn, timeDivider, withEarlierSteps } from './conversation'
import { Running } from './ComposerStatus'
import { Turn } from './MessageTools'
import { Process } from './Process'
import { Reader, type Bars } from './Reader'
import { type ReadingPosition, type TurnPage } from './reading'
import { RecordedPrompt, Truncated } from './Steps'
import { Button, s } from './ui'

export class MessageBoundary extends Component<{text:string,children:ReactNode}> {
  override state={failed:false}
  static getDerivedStateFromError(){ return {failed:true} }
  override render(){ return this.state.failed ? <Text selectable style={s.response}>{this.props.text}</Text> : this.props.children }
}

type Props={
  title?:string, agent?(id:string):void, tasks?:ReactNode, bars?:Bars,position?:ReadingPosition,client:Client,session:string,turns:ExternalTurn[],live?:ExternalLive,children?:ReactNode,note?:string,
  more?():Promise<void>,process(turn:number,before:number):Promise<TurnPage|undefined>,
  replace(turn:ExternalTurn):void,onLink?(id:string,turn?:string):void
}

type RecordedProps=Pick<Props,'client'|'session'|'agent'|'tasks'|'onLink'|'process'|'replace'> & {
  turn:ExternalTurn, divider?:string|false, spaced:boolean, reply:boolean
}
const RecordedCell=memo(function RecordedCell({turn,client,session,agent,tasks,process,replace,onLink,divider,spaced,reply}:RecordedProps){
  async function earlier(indices:number[],display:Parameters<typeof withEarlierSteps>[3]){
    const {turn:loaded,missing}=await withEarlierSteps(turn,indices,process,display)
    if(loaded!==turn)replace(loaded)
    return missing
  }
  const missing=missingStart(turn)
  return <MessageBoundary text={turn.answer || turn.user || ''}>
    <Turn divider={divider} spaced={spaced}>
      {missing && <Text style={s.caption}>{missingHistory}</Text>}
      {turn.cleared && <Text style={s.caption}>对话已清空</Text>}
      <RecordedPrompt text={turn.user} images={turn.images} length={turn.userLength} client={client} session={session}/>
      <Process client={client} session={session} turn={externalTurn(turn)} onLink={onLink} agent={agent}
        earlier={turn.omittedProcess?earlier:undefined} reply={reply} tasks={tasks}/>
      <Truncated length={turn.answerLength} text={turn.answer}/>
    </Turn>
  </MessageBoundary>
},(a,b)=>a.turn===b.turn && a.tasks===b.tasks && a.divider===b.divider && a.spaced===b.spaced &&
  a.reply===b.reply && a.session===b.session && a.client===b.client && a.agent===b.agent && !a.turn.omittedProcess)

export function Recorded({client,title,agent,tasks,session,bars,position:saved,turns,live,children,note,more,process,replace,onLink}:Props) {
  const position=useRef<ReadingPosition>({}).current
  const [loading,load]=useState(false)
  const last=turns.at(-1)
  const reply=turns.findLast(t=>!!t.answer) ?? last
  const latest=[last?.number,last?.answer?.length,last?.processCount,last?.status].join('/')
  let previous:number|undefined
  const cells=turns.map((turn,i)=>{
    const at=turn.startedAt ?? turn.endedAt
    const divider=at!=null && timeDivider(at,previous)
    previous=turn.endedAt ?? at ?? previous
    return <RecordedCell key={turn.number} turn={turn} divider={divider} spaced={!!i} reply={turn===reply}
      tasks={turn===reply?tasks:undefined} client={client} session={session} agent={agent} onLink={onLink}
      process={process} replace={replace}/>
  })
  return <><Reader activeId={last?.status==='running'?String(last.number):undefined} bars={bars} position={saved ?? position} latest={latest}>
    {children}
    {more && <Button key="older" quiet title={loading?'加载中…':'加载更早对话'} disabled={loading||!client.online}
      onPress={async()=>{load(true);await more();load(false)}}/>}
    {cells}
    {!!note && <Text key="note" style={s.caption}>{note}</Text>}
  </Reader>
  {!bars && last?.status==='running' && <Running key={last.number} title={title} plan={externalTurn(last).checklist} label={externalTurn(last).running} startedAt={last.startedAt ?? live?.startedAt}/>}</>
}
