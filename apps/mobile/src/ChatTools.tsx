import { addBookmark } from './bookmarks'
import { Handoff } from './Handoff'
import { temporary } from './ProjectPicker'
import { relaySummary, sessionLinks } from './session-links'
import { haptic } from './haptic'
import { GitBranches } from './GitBranches'
import { TurnSummarySheet } from './TurnSummarySheet'
import { bodyTurns, turnOptions } from './conversation'
import { colors } from './theme'
import { SearchHits } from './SearchHits'
import { groupHits, stateLabel } from './session-list'
import { checkLabel } from './timeline'
import { FileChanges } from './FileChanges'
import { confirmDelete } from './delete'
import { useDismissal } from './Motion'
import { useLookup } from './useLookup'
import { useEffect, useState } from 'react'
import { Alert, Pressable, Switch, Text, TextInput, View } from 'react-native'
import { requireNativeModule } from 'expo'
import { File, Paths } from 'expo-file-system'
import type { SearchHit, PhoneAction } from '@clef/contracts'
import { decisionKey, type Client } from './client'
import { active, routeName, type Session } from './tasks'
import { Copy } from './MessageTools'
import { duration } from './reading'
import { compactTokens } from './dispatch'
import { Sheet, MenuItem, Option } from './Sheet'
import { MessageActions } from './ChatMenus'
import type { MessageAnchor } from './layout'
import { s, Button, EmptyState, Icon, muted } from './ui'
import { randomId } from './crypto'

export type ToolsPage = {kind:'summary'|'search'|'files'|'details'|'turn'|'delegate'|'run', session?:Session,turn?:string,text?:string,anchor?:MessageAnchor,hasFiles?:boolean,quick?:'选择文字'|'差异'|'分支'|'撤销与回退'}
type Job={routeId:string,profile?:string,prompt:string,after:number[]}
const message = (e:unknown)=>e instanceof Error ? e.message : '操作未完成'
const show = (n?:number)=>n==null?'—':n.toLocaleString()
const prompt = (title:string,detail:string,yes:()=>void,danger=false)=>
  Alert.alert(title,detail,[{text:'取消',style:'cancel'},{text:'确认',style:danger?'destructive':'default',onPress:yes}])

export function Lookup({client,session,project,initial='',files=false,choose}:{
  client:Client,session?:Session,project?:string,initial?:string,files?:boolean,choose(hit:SearchHit):void
}){
  const [text,type]=useState(initial)
  const {hits,note,more,loadMore}=useLookup(client,text,session?.session,files,project)
  const visible=!session && !files ? new Set(client.visibleSummary.sessions.map(row=>row.session)) : undefined
  const results=visible?hits.filter(h=>visible.has(h.sessionId)):hits
  return <View style={{gap:8}}>
    <TextInput placeholderTextColor={muted} autoFocus autoCorrect={false} autoCapitalize="none" clearButtonMode="while-editing" style={s.input} maxLength={512}
      placeholder={files?'输入文件名或路径':'搜索标题、消息、工具或路径'} value={text} onChangeText={type}/>
    {files ? hits.map((h,i)=><Option key={i} title={h.path || '文件'} detail={h.line?'第 '+h.line+' 行':''} onPress={()=>choose(h)}/>) :
      [...groupHits(results)].map(([id,items])=><SearchHits key={text+'/'+id} hits={items} choose={choose}
        title={client.local.chats?.[id]?.name || client.summary.sessions.find(r=>r.session===id)?.title || '会话'}/>)}
    {note ? <Text style={s.muted}>{note}</Text> : !results.length && (files || !!text.trim()) &&
      <EmptyState compact icon="magnifyingglass" title="没有匹配结果"/>}
    {more&&!note&&<Button quiet title="更多结果" onPress={loadMore}/>}
  </View>
}

function Assign({client,session,send,initial}:{client:Client,session:Session,send:(jobs:Job[])=>void,initial?:string}){
  const profiles=client.local.catalog.profiles
  const [jobs,set]=useState<Job[]>([{routeId:session.execution?.routeId||profiles[0]?.routeId||'',prompt:initial||'',after:[]}])
  const [pick,open]=useState(-1)
  const edit=(i:number,p:Partial<Job>)=>set(last=>last.map((v,j)=>i===j?{...v,...p}:v))
  if(pick>=0)return <View>
    <Option title="返回任务" onPress={()=>open(-1)}/>
    {profiles.map((p,i)=><Option key={i} title={routeName(client.local.catalog,p.routeId)}
      detail={p.profile||'普通配置'} selected={p.routeId===jobs[pick].routeId && p.profile===jobs[pick].profile}
      onPress={()=>{edit(pick,{routeId:p.routeId,profile:p.profile});open(-1)}}/>)}
  </View>
  return <View style={{gap:11}}>
    <Text style={s.caption}>{session.title} · 分别选择执行端和前置任务，确认后才开始派发。</Text>
    {jobs.map((j,i)=><View key={i} style={[s.inset,{gap:7}]}>
      <Option title={(i+1)+' · '+routeName(client.local.catalog,j.routeId)} detail={j.profile||'执行端配置'} onPress={()=>open(i)}/>
      <TextInput placeholderTextColor={muted} multiline maxLength={32000} style={[s.input,{minHeight:72}]} value={j.prompt} placeholder="任务说明" onChangeText={prompt=>edit(i,{prompt})}/>
      {jobs.slice(0,i).map((_,k)=><Option key={k} title={'等待任务 '+(k+1)} selected={j.after.includes(k)}
        onPress={()=>edit(i,{after:j.after.includes(k)?j.after.filter(n=>n!==k):[...j.after,k]})}/>)}
    </View>)}
    {jobs.length<12&&<Button quiet title="添加任务" onPress={()=>set([...jobs,{...jobs.at(-1)!,prompt:'',after:[]}])}/>}
    {jobs.length>1&&<Button quiet title="移除末项" onPress={()=>set(jobs.slice(0,-1))}/>}
    <Button title={'确认派发 '+jobs.length+' 个任务'} disabled={!client.canDecide||jobs.some(j=>!j.routeId||!j.prompt.trim())}
      onPress={()=>prompt('确认分工？',jobs.map((j,i)=>(i+1)+'. '+routeName(client.local.catalog,j.routeId)+' · '+j.prompt.slice(0,42)+(j.after.length?'（依赖 '+j.after.map(k=>k+1).join('、')+'）':'')).join('\n'),()=>send(jobs))}/>
  </View>
}

export function ChatTools({page,client,close,go,notify,onInsert,childrenList,bars}:{
  bars:MessageAnchor['bars']
  client:Client,page:ToolsPage,close():void,go:(id:string,turn?:string)=>void,notify(text:string):void,onInsert():void,childrenList?:()=>void
}){
  const row=client.summary.sessions.find(s=>s.session===page.session?.session)??page.session
  const id=row?.session||''
  const [upstream]=useState(()=>page.kind==='details'?sessionLinks()[id]:undefined)
  const title=client.local.chats?.[id]?.name || row?.title || ''
  const {dismiss,modal}=useDismissal()
  const [info,set]=useState<any>()
  const [busy,hold]=useState(false)
  const [error,report]=useState('')
  const [diff,inspect]=useState('')
  const [preview,review]=useState<any>()
  const [name,rename]=useState('')
  const [merge,merging]=useState(false)
  const [convert,converting]=useState(false)
  const focus=page.turn
  const [section,visit]=useState<string>(page.quick ?? '')
  const [emptyDiff,markEmpty]=useState(false)
  const connected=client.online && client.enhanced && !row?.external
  useEffect(()=>{
    if(!id||!row||!connected||page.kind==='search'||page.kind==='delegate'||page.quick==='选择文字'||page.quick==='差异')return
    let live=true
    client.sessionInfo(row).then(value=>{if(live)set(value)},e=>{if(live)report(message(e))})
    return ()=>{live=false}
  },[id,connected,page.kind,focus,page.hasFiles])
  async function action(input:PhoneAction){
    if(busy)return
    hold(true);report('')
    try{
      const value=await client.tool(input)
      if(input.kind==='diff'){
        if(!value.diff||value.diff==='暂无可显示的差异'){markEmpty(true);report('暂无可显示的差异')}
        else inspect(value.diff)
        return
      }
      if(input.kind==='export'){
        const f=new File(Paths.cache,'clef-'+randomId()+value.extension)
        f.writeSync(value.text)
        if(!await requireNativeModule('ClefPreview').open(f.uri,true))throw Error('无法打开分享菜单')
        return
      }
      if((input.kind==='undo'||input.kind==='rewind')&&!input.previewRef){
        haptic('warning')
        review({...value,action:input});return
      }
      if((input.kind==='retry'||input.kind==='fork')&&value.sessionId) {
        client.openWhenReady(value.sessionId);close();return
      }
      if(input.kind==='rewind'||input.kind==='undo')client.reloadSession(id)
      close()
      notify(input.kind==='delegate'?'已派发':input.kind==='stopRun'?'已请求停止':'操作已完成')
    }catch(e){report(message(e))}finally{hold(false)}
  }
  const {t,routeId,insert,availableDiff,fork,undo,rewind}=turnOptions(client,row,focus,page.hasFiles,info?.turns)
  const text = page.text ?? t?.input ?? ''
  const peers=client.summary.sessions.filter(r=>r.run===row?.run && !r.continuation && !r.external)
  const pending=client.summary.decisions.filter(d=>peers.some(r=>r.session===d.sessionId)&&d.decision.prompt.kind==='worktree')
  const names={summary:'会话汇总',details:'会话详情',turn:'消息选项',search:row?'搜索当前会话':'全文搜索',files:'引用文件',delegate:'派发子会话',run:'任务管理'}
  const can=connected && client.canDecide && !row?.continuation
  function confirmFork(){
    if(!fork || !focus)return
    Alert.alert('从这里新建会话？','保留原会话，将截至这条回复的对话复制到新会话。',[
      {text:'取消',style:'cancel',onPress:page.quick?close:undefined},
      {text:'确认',onPress:()=>action({kind:'fork',session:id,turn:focus})},
    ])
  }
  useEffect(()=>{
    if(page.quick==='差异' && connected && focus && page.hasFiles)void action({kind:'diff',session:id,turn:focus})
  },[])
  useEffect(()=>{
    if(page.quick==='分支' && info){
      if(fork)confirmFork()
      else report('会话状态已变化，无法新建分支。')
    }
  },[info])
  const back=()=>{
    if(busy)return
    if(!merge&&!diff&&!preview&&!convert) visit('')
    merging(false);inspect('');review(undefined);report('');converting(false)
  }
  const sheetTitle=merge?'合并预览':diff?'文件差异':preview?preview.action.kind==='undo'?'撤销文件改动':'回退会话':convert?'转为项目':section||names[page.kind]
  const menu=!!focus&&!section&&!diff&&!preview && !!page.anchor && !error
  const retry=can && row?.state==='failed' && !row.closed && (!focus||focus===row.currentTurn)
  async function copy(value:string){
    try{ await requireNativeModule('ClefPreview').copyText(value);close();notify('已复制') }
    catch{report('复制失败，请选择文字后重试')}
  }
  const visible=row && client.timeline && (page.kind==='details'||page.kind==='summary') ? bodyTurns(client.timeline,row,client.local.prompts) : []
  if(row && section==='成果接力')return <Handoff client={client} close={close} upstream={id}
    projectId={row.temporary?temporary:row.projectId} summary={relaySummary(title,visible.at(-1),info?.turns?.at(-1)?.result)}/>
  if(page.kind==='summary'||section==='对话记录')return <TurnSummarySheet client={client} turns={visible} info={info}
    close={close} back={section?back:undefined} go={turn=>{close();go(id,turn)}}/>
  if(section==='Git 分支')return <Sheet full title="Git 分支" back={back} close={close}>
    <GitBranches client={client} session={id}/>
  </Sheet>
  const group={backgroundColor:colors.surface,borderRadius:10,paddingHorizontal:8,overflow:'hidden' as const}
  const divider=<View style={{height:.5,marginLeft:7,backgroundColor:colors.line}}/>
  return <Sheet modal={modal} title={sheetTitle} close={busy?()=>{}:close} full={!!diff||section==='选择文字'||page.kind==='details'}
    anchor={menu && page.anchor ? {...page.anchor,bars} : undefined} back={page.quick && !preview ? undefined : section||diff||preview||merge||convert?back:undefined}>
    {error==='暂无可显示的差异' ? <EmptyState compact icon="doc.text" title={error}/> :
      !!error && <Text style={[s.muted,{padding:12}]}>{error}</Text>}
    {busy&&!menu&&<Text style={s.muted}>正在处理…</Text>}
    <View pointerEvents={busy?'none':'auto'} style={menu && {flexDirection:'row',alignItems:'center'}}>
      {page.kind==='search'||section==='搜索当前会话'?<Lookup client={client} session={row} initial={page.text} choose={h=>go(h.sessionId,h.turnId)}/>:
      row && (merge?<View style={{gap:12}}>
        {pending.map(d=>d.decision.prompt.kind==='worktree'&&<View key={d.sessionId} style={s.inset}>
          <Text style={s.text}>{peers.find(r=>r.session===d.sessionId)?.title} → {d.decision.prompt.preview.targetBranch}</Text>
          <Text style={s.caption}>{d.decision.prompt.preview.files?.length??d.changes?.files.length??'—'} 个文件 · {checkLabel(d.checks)||'未检查'}</Text>
          <FileChanges merge files={d.decision.prompt.preview.files??d.changes?.files??[]} client={client} session={d.sessionId} turn={d.decision.turnId}/>
        </View>)}
        <Button disabled={!pending.length} title="确认合并以上变更" onPress={()=>{
          const items=pending.flatMap(d=>d.decision.prompt.kind==='worktree'?[{decision:decisionKey(d.decision),preview:d.decision.prompt.preview}]:[])
          prompt('按依赖顺序合并 '+items.length+' 项？','首项合入会推进目标分支，同仓其余分支需重新审阅。冲突或预览失效时暂停，已合并项保留。',()=>action({kind:'mergeBatch',session:id,items}))
        }}/>
      </View>:diff?<View style={{gap:10}}><Copy text={diff} label="复制差异"/><Text selectable style={s.mono}>{diff}</Text></View>:preview?<View style={{gap:12}}>
        <Text style={s.text}>{preview.action.kind==='undo'?'仅撤销文件变更，保留对话。':'移除此轮及之后的对话，并恢复文件。'}</Text>
        <Text style={s.caption}>{preview.turnIds?.length} 轮 · {preview.files?.length} 个文件</Text>
        <Text selectable style={s.mono}>{preview.files?.join('\n')}</Text>
        <Button quiet title="取消" onPress={back}/>
        <Button danger disabled={!can||active(row)||!!row.closed||!preview.ref} title={preview.action.kind==='undo'?'确认撤销文件改动':'确认回退会话'} onPress={()=>action({...preview.action,previewRef:preview.ref})}/>
      </View>:convert?<View style={{gap:8}}><TextInput placeholderTextColor={muted} autoFocus maxLength={80} placeholder="项目名称" value={name} onChangeText={rename} style={s.input}/>
        <Button title="确认转为项目" disabled={!name.trim()} onPress={()=>action({kind:'convertProject',session:id,name:name.trim()})}/></View>:
      page.kind==='delegate'?<Assign client={client} session={row} initial={page.text} send={jobs=>action({kind:'delegate',session:id,attempt:row.attempt,jobs})}/>:
      section==='选择文字'?<View style={{gap:14}}><Copy text={text} label="复制全文"/><Text selectable style={s.text}>{text}</Text></View>:
      section==='差异'||section==='分支'?null:
      section==='撤销与回退'?<>
        {undo&&focus&&<Option next icon="arrow.uturn.backward" title="撤销文件改动" detail="保留对话" onPress={()=>action({kind:'undo',session:id,turn:focus})}/>}
        {rewind&&focus&&<Option next icon="clock.arrow.circlepath" title="回退到这条消息之前" onPress={()=>action({kind:'rewind',session:id,turn:focus})}/>}
        <Text style={s.muted}>{!info && !error?'正在读取可用操作…':undo||rewind?'先预览受影响的文件和消息，确认后才会执行。':'会话状态已变化，请返回后重新查看。'}</Text>
      </>:focus?<MessageActions copy={text ? ()=>copy(text) : undefined} select={()=>visit('选择文字')}
        bookmark={text?()=>{
          addBookmark(text,{sourceKind:row.external?'external':'mac',sourceTitle:title,sourceSessionId:id,sourceTurnId:focus})
          haptic('success');close();notify('已收藏')
        }:undefined}
        insert={text && insert ? ()=>{
            insert(text)
            dismiss(()=>{close();onInsert()})
          } : undefined}>
        <MenuItem title="定位到这轮" short="定位" icon="scope" onPress={()=>go(id,focus)}/>
        {!menu&&connected&&!info&&!error&&<Text style={[s.caption,{padding:14}]}>正在读取可用操作…</Text>}
        {t?.restored&&<Text style={[s.caption,{padding:14}]}>本轮文件改动已撤销</Text>}
        {availableDiff&&!emptyDiff&&<MenuItem icon="doc.text" title="查看文件差异" short="差异" onPress={()=>action({kind:'diff',session:id,turn:focus})}/>}
        {fork&&<MenuItem icon="arrow.triangle.branch" title="从这里新建会话" short="分支" onPress={confirmFork}/>}
        {retry&&<MenuItem icon="arrow.clockwise" title="重试失败任务" short="重试" onPress={()=>prompt('重试失败任务？','将重新执行上次失败的任务。',()=>action({kind:'retry',session:id,attempt:row.attempt}))}/>}
        {(undo||rewind)&&<MenuItem danger short="回退" icon="arrow.uturn.backward" title={undo?'撤销与回退':'回退会话'} onPress={()=>visit('撤销与回退')}/>}
      </MessageActions>:section==='导出会话'?<>
        <Text style={s.muted}>包含对话和工具记录，不含附件。</Text>
        {can&&(['markdown','json'] as const).map(format=><Option key={format} icon="square.and.arrow.up" title={format==='json'?'导出 JSON':'导出 Markdown'} onPress={()=>action({kind:'export',format,session:id})}/>)}
      </>:section==='任务管理'||page.kind==='run'?<View style={{gap:12}}>
          {peers.map(r=><View key={r.session}>
            <Option title={client.local.chats?.[r.session]?.name||r.title} detail={stateLabel(r.state)} onPress={()=>go(r.session)}/>
            {!!r.dependencies?.length&&<Text style={s.caption}>前置任务 · {r.dependencies.map(k=>peers.find(p=>p.taskId===k)?.title||k).join('、')}</Text>}
            <Text style={s.caption}>{show(r.tokens)} tokens</Text>
          </View>)}
          {can&&peers.some(active)&&<Button danger quiet title="停止整批任务" onPress={()=>prompt('停止整批任务？','此操作会停止同批运行的主会话和子任务。',()=>action({kind:'stopRun',session:id,attempt:row.attempt}),true)}/>}
          {can&&pending.length>0&&<Option title={'审阅并批量合并 · '+pending.length} onPress={()=>merging(true)}/>}
          {can&&!peers.some(active)&&!pending.length&&<Option title="结案当前批次" onPress={()=>prompt('确认结案？','尚未结束的任务会阻止结案。',()=>action({kind:'finishRun',session:id,attempt:row.attempt}))}/>}
      </View>:<View style={{gap:8}}>
        <View style={group}>
          {client.online && client.selected===id && !!(client.branch || row.repoId || row.projectId || info?.projectId ||
            row.isolation==='worktree' || row.external && !row.discovered) && <>
            <View style={[s.row,{paddingHorizontal:7,gap:6}]}>
              <Pressable style={[s.option,{flex:1}]} onPress={()=>visit('Git 分支')}>
                <Text style={s.text}>Git 分支</Text>
                <Text numberOfLines={1} style={[s.mono,{flex:1,textAlign:'right'}]}>{client.branch||'查看分支'}</Text>
                <Icon name="chevron.right" size={13} color={colors.muted}/>
              </Pressable>
              {!!client.branch && <Copy text={client.branch} label="复制分支名"/>}
            </View>
            {divider}
          </>}
          <View style={[s.option,{paddingHorizontal:7}]}>
            <Text style={s.text}>执行端与模型</Text>
            <View style={[s.col,{alignItems:'flex-end'}]}>
              <Text selectable style={s.muted}>{[routeName(client.local.catalog,routeId),row.execution?.model,row.execution?.effort].filter(Boolean).join(' · ')}</Text>
              {info && <Text style={s.caption}>上下文 {compactTokens(info.context?.contextUsed)} / {compactTokens(info.context?.contextLimit)}</Text>}
            </View>
          </View>
          {info && <Text style={[s.caption,{marginHorizontal:7,marginBottom:10}]}>输入 {compactTokens(info.totals?.input)} · 输出 {compactTokens(info.totals?.output)} · 用时 {info.totals?.durationMs!=null?duration(Math.round(info.totals.durationMs/1000)):'—'}</Text>}
          {row.external&&<Text style={[s.muted,{marginHorizontal:7,marginBottom:10}]}>外部主会话 · 在原客户端占用期间仅可查看。</Text>}
        </View>
        <View style={group}>
          {[
            upstream && client.summary.sessions.some(r=>r.session===upstream) && <Option next title="上游来源会话" onPress={()=>go(upstream)}/>,
            !row.external && (row.state==='succeeded'||row.state==='ended') &&
              <Option next title="基于本会话结论开新任务" onPress={()=>visit('成果接力')}/>,
            connected&&<Option next title="搜索当前会话" onPress={()=>visit('搜索当前会话')}/>,
            !!visible.length&&<Option next title={'对话记录 ('+visible.length+')'} onPress={()=>visit('对话记录')}/>,
            childrenList&&<Option next title="子会话" onPress={()=>dismiss(childrenList)}/>,
            connected&&peers.length>0&&<Option next title={'任务管理 ('+peers.length+')'} onPress={()=>visit('任务管理')}/>,
            row.temporary&&can&&!row.closed&&<Option next title="转为项目" onPress={()=>converting(true)}/>,
          ].filter(Boolean).map((item,i)=><View key={i}>{i>0&&divider}{item}</View>)}
        </View>
        <View style={group}>
          {client.device?.access!=='readOnly' && !row.discovered && <>
            <View style={[s.row,{height:56,paddingHorizontal:7,justifyContent:'space-between'}]}>
              <Text style={s.text}>置顶聊天</Text>
              <Switch accessibilityLabel="置顶聊天" trackColor={{true:colors.green}} value={!!client.local.chats?.[id]?.pinned}
                onValueChange={value=>client.pin(id,value)}/>
            </View>
            {divider}
            <Option next title={client.local.chats?.[id]?.archived?'取消归档':'归档会话'} onPress={()=>{client.archive(id,!client.local.chats?.[id]?.archived);close()}}/>
            {divider}
          </>}
          <Option next title="复制会话链接" onPress={()=>copy('clef://session/'+id)}/>
          {can&&<>{divider}<Option next title="导出会话" onPress={()=>visit('导出会话')}/></>}
        </View>
        {can&&<Pressable style={[s.tap,group,{minHeight:56}]} onPress={()=>confirmDelete(client,row,close)}>
          <Text style={[s.text,{color:colors.red}]}>永久删除会话</Text>
        </Pressable>}
        {can&&row.state==='failed'&&(!focus||focus===row.currentTurn)&&<Button title="重试失败任务" onPress={()=>prompt('重试失败任务？','将重新执行上次失败的任务。',()=>action({kind:'retry',session:id,attempt:row.attempt}))}/>}
      </View>)}
    </View>
  </Sheet>
}
