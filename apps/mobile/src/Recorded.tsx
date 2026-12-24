import { missingStart, missingHistory } from '../../../packages/provider-admin/src/turns.ts'
import { Component, useRef, useState, type ReactNode } from 'react'
import { Text } from 'react-native'
import type { ExternalLive, ExternalTurn } from '@clef/contracts'
import type { Client } from './client'
import { failureReason, timeDivider } from './conversation'
import { Response } from './Markdown'
import { Entry, Failure, ReplyFooter, Turn } from './MessageTools'
import { Process } from './Process'
import { Reader, type Bars } from './Reader'
import { prependProcess, type ReadingPosition, type TurnPage } from './reading'
import { Exchange, RecordedPrompt, Truncated } from './Steps'
import { Button, s } from './ui'

export class MessageBoundary extends Component<{text:string,children:ReactNode}> {
  override state={failed:false}
  static getDerivedStateFromError(){ return {failed:true} }
  override render(){ return this.state.failed ? <Text selectable style={s.response}>{this.props.text}</Text> : this.props.children }
}

type Props={
  bars?:Bars,position?:ReadingPosition,client:Client,session:string,turns:ExternalTurn[],live?:ExternalLive,children?:ReactNode,note?:string,
  more?():Promise<void>,process(turn:number,before:number):Promise<TurnPage|undefined>,
  replace(turn:ExternalTurn):void,onLink?(id:string,turn?:string):void
}

export function Recorded({client,session,bars,position:saved,turns,live,children,note,more,process,replace,onLink}:Props) {
  const position=useRef<ReadingPosition>({}).current
  const [loading,load]=useState(false)
  const last=turns.at(-1)
  const reply=turns.findLast(t=>!!t.answer)
  const latest=[last?.number,last?.answer?.length,last?.processCount,last?.status].join('/')
  let previous:number|undefined
  const cells=turns.map((turn,i)=>{
    const at=turn.startedAt ?? turn.endedAt
    const divider=at!=null && timeDivider(at,previous)
    previous=turn.endedAt ?? at ?? previous
    const running=turn.status==='running'
    async function earlier(){
      const page=await process(turn.number,turn.omittedProcess)
      if(!page?.turns?.length)return false
      replace(prependProcess(turn,page.turns[0].process,page.next))
      return true
    }
    const missing=missingStart(turn)
    return <MessageBoundary key={turn.number} text={turn.answer || turn.user || ''}>
      <Turn divider={divider} spaced={!!i}>
        {missing && <Text style={s.caption}>{missingHistory}</Text>}
        {turn.cleared && <Text style={s.caption}>对话已清空</Text>}
        <RecordedPrompt text={turn.user} images={turn.images} length={turn.userLength} client={client} session={session}/>
        <Process client={client} session={session} external={missing?{...turn,process:turn.process.slice(0,-1),processCount:turn.processCount-1}:turn} earlier={earlier}
          live={running?live:undefined} running={running?'正在处理':undefined}/>
        {turn.process.map((item,index)=>(item.kind==='steer'||item.kind==='question') &&
          <Exchange key={turn.omittedProcess+index} item={item} session={session} client={client}/>)}
        {!!turn.answer && <Response text={turn.answer} onLink={onLink}/>}
        <Truncated length={turn.answerLength} text={turn.answer}/>
        {turn.status==='stopped' && <Entry name="stop.fill" label="已停止"/>}
        {turn.status==='failed' && <Failure text={turn.error} reason={failureReason(turn.error)}/>}
        {turn===reply && !!turn.answer && <ReplyFooter text={turn.answer}/>}
      </Turn>
    </MessageBoundary>
  })
  return <Reader bars={bars} position={saved ?? position} latest={latest}>
    {children}
    {more && <Button key="older" quiet title={loading?'加载中…':'加载更早对话'} disabled={loading||!client.online}
      onPress={async()=>{load(true);await more();load(false)}}/>}
    {cells}
    {!!note && <Text key="note" style={s.caption}>{note}</Text>}
  </Reader>
}
