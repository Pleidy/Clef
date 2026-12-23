import { limits } from '../report'

export type Activity='active'|'idle'|'leaving'
export type Ticket={seq:number;at:number;windowMs:number;activity:Activity;single:boolean}
type Slot={ticket:Ticket;retryAt?:number;retried?:boolean;again?:boolean}
type Schedule={
  interval:number;heartbeat:number;maxAge:number;seq:number;start?:number;previous?:number;lastActive?:number
  mode:'active'|'idle'|'quiet';paused:boolean;offline:boolean;until:number;backoff:number;failures:number
  slot?:Slot;waiting?:Ticket
}
export function initial(config=limits):Schedule{
  return {interval:config.intervalSeconds*1000,heartbeat:config.heartbeatSeconds*1000,maxAge:config.maxAgeSeconds*1000,
    seq:0,mode:'quiet',paused:false,offline:false,until:0,backoff:0,failures:0}
}
export type Outcome={kind:'ok';interval?:number}|{kind:'limit';seconds:number}|{kind:'fail'|'again'|'lost'}
type Tick={at:number;active:boolean;event?:'pause'|'resume'|'networkOff'|'networkOn'}
type Finish={at:number;seq:number;outcome:Outcome}
// A monotonic timestamp and jitter factor are inputs. The caller owns the immutable bodies by seq.
export function schedule(prev:Schedule,input:Tick|Finish,jitter=1){
  const state={...prev}, t=input.at
  let build:Ticket|undefined,send:Ticket|undefined,discard=false,gap=false
  const lost:number[]=[]
  function fail(ticket:Ticket){
    lost.push(ticket.seq)
    if(++state.failures>=2)state.backoff=t+Math.round(Math.min(300000,5000*2**(state.failures-2))*jitter)
  }
  function create(activity:Activity,single=false){
    if(state.waiting)lost.push(state.waiting.seq)
    state.waiting=build={seq:++state.seq,at:t,windowMs:t-(state.start??t),activity,single}
    state.start=t
    const slot=state.slot
    if(slot?.retryAt!=null&&(single||slot.retryAt>t)){
      fail(slot.ticket)
      state.slot=undefined
    }
  }
  function deliver(){
    if(!state.slot&&state.waiting){
      state.slot={ticket:state.waiting,retryAt:t}
      state.waiting=undefined
    }
    const slot=state.slot
    if(!slot||slot.retryAt==null||slot.retryAt>t)return
    if(t-slot.ticket.at>state.maxAge){
      fail(slot.ticket)
      state.slot=undefined
    }else{
      send=slot.ticket
      state.slot={...slot,retryAt:undefined}
    }
  }
  const ready=()=>!state.offline&&t>=state.until&&t>=state.backoff
  if('outcome' in input){
    const {outcome:o}=input,slot=state.slot
    if(slot&&slot.ticket.seq===input.seq&&slot.retryAt==null){
      const {ticket}=slot
      state.slot=undefined
      if(o.kind==='ok'){
        state.failures=0
        if(o.interval!=null)state.interval=Math.min(300,Math.max(5,o.interval))*1000
      }else if(o.kind==='limit'){
        state.until=t+Math.min(3600,Math.max(5,o.seconds))*1000
        lost.push(ticket.seq)
      }else if(o.kind==='again'&&!slot.again){
        state.slot={...slot,again:true}
        send=ticket
      }else if(o.kind==='fail'&&!ticket.single&&!slot.retried&&t+2000-ticket.at<=state.maxAge){
        state.slot={...slot,retried:true,retryAt:t+2000}
      }else fail(ticket)
      if(!state.slot&&state.waiting&&ready())deliver()
    }
  }else{
    const leaving=input.event==='pause'&&!state.paused
    if(input.event==='pause'||input.event==='resume')state.paused=input.event==='pause'
    if(input.event==='networkOff'){
      state.offline=true
      for(const ticket of [state.slot?.ticket,state.waiting])if(ticket)lost.push(ticket.seq)
      state.slot=state.waiting=undefined
    }else if(input.event==='networkOn')state.offline=false
    gap=state.previous!=null&&t-state.previous>15000
    if(gap||state.start==null)state.start=t
    state.previous=t
    if(input.active)state.lastActive=t
    const since=t-(state.lastActive??-Infinity)
    state.mode=since<15000?'active':since<600000?'idle':'quiet'
    if(leaving&&prev.mode!=='quiet'&&!state.offline&&t>=state.until){
      create('leaving',true)
      deliver()
    }
    if(state.paused||!ready())discard=true
    else{
      if(state.mode==='quiet'){
        if(prev.mode!=='quiet')create('leaving')
        else discard=true
      }else if(t-state.start>=(state.mode==='active'?state.interval:Math.max(state.interval,state.heartbeat)))create(state.mode)
      deliver()
    }
    if(discard)state.start=t
  }
  return {state,build,send,lost,gap,discard}
}
