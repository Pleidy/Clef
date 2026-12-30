export const scrollText=Array.from({length:16},(_,i)=>
  '\n\n第 '+(i+1)+' 组 · 目录匹配验证\n\n相同文件名优先匹配当前目录，其余结果按更新时间排序。').join('')

export function liveFixture(now,extra='') {
  const session={nativeId:'external',driver:'claude',cwd:'/project',title:'改进目录搜索',updatedAt:now,writer:null}
  const rows=['调整匹配顺序','补齐排序测试'].map((title,i)=>({session:'child-'+i,title,run:'batch',masterSessionId:'external',
    turnId:'turn'+i,attempt:'a'+i,projectId:'/project',origin:'delegated',state:'running',pending:0,provider:'codex',
    model:'gpt-5.4',startedAt:now-94000+i*1000,updatedAt:now}))
  const steps=[{title:'核对排序',status:'in_progress'},{title:'验证结果',status:'pending'}]
  const tools=[{name:'Read',summary:'search.ts',status:'done'},{name:'Bash',summary:'pnpm test search',status:'failed'},
    {name:'mcp__clef__agent_batch',summary:'agent_batch',status:'done'}]
  const active={name:'Bash',summary:'pnpm test --filter search --run',status:'running'}
  const messages=[
    {role:'user',text:'让当前目录优先，补齐测试。'},
    {role:'assistant',text:'先检查 **路径匹配**。'},
    {role:'assistant',text:'',meta:{tools,images:[{file:'sample',name:'0.search.png'}]},outputs:{2:'session=child-0 session=child-1'}},
    {role:'assistant',text:'已派出两项任务，正在核对 `rank.ts`。'+extra,meta:{steps}},
    {role:'assistant',text:'',meta:{tools:[active]},at:now-2000}]
  const tasks=rows.map((row,i)=>{
    const {turnId,session:sessionId,attempt:attemptId}=row
    const input=i?'验证当前目录优先的排序规则。':'调整同名文件的匹配顺序。'
    const text=i?['先跑 **排序测试**。','新增用例覆盖了同名文件。']:
      ['检查 **比较器** 的实现。','已更新 `rank.ts` 的路径权重，正在回归验证。'+extra]
    return {row,turn:{sessionId,turnId,attemptId,progress:['running']},children:[],decisions:[],
      info:{turns:[{turnId,status:'running',input}],queue:[],artifacts:[],capabilities:{commands:[]},status:'open',workspaceId:'/project'},
      messages:text.map((text,index)=>({sessionId,turnId,messageId:'m'+index,blockId:'text',kind:'text',mode:'final',version:1,text})),
      activity:{messages:[{id:'m0',index:0},{id:'m1',index:2}],images:[],steps:[
        {id:'read',kind:'tool',tool:'Read',title:'rank.ts',category:'read',paths:['rank.ts'],status:'success'},
        {id:'test',kind:'tool',title:'pnpm test search',command:'pnpm test search',status:'success'},
        {id:'lint',kind:'tool',title:'pnpm lint',command:'pnpm lint',status:'running',startedAt:now-65000}],
        plan:i?undefined:{steps:[{title:'检查排序权重',status:'in_progress'},{title:'回归验证',status:'pending'}]}}}
  })
  return {session,rows,messages,tasks,live:{active:true,startedAt:now-163000,tools:[active],steps}}
}

export function transcript(root) {
  return [...root.querySelectorAll('.turn-input,.turn-process strong,.segment-summary,.turn-process code,.check-step')]
    .map(node=>node.getAttribute('aria-label') || node.textContent)
}

export const childTranscript=['调整同名文件的匹配顺序。','比较器','已运行 1 个命令，已读取 1 个文件','rank.ts','检查排序权重','回归验证']
export const expectedTranscript=['让当前目录优先，补齐测试。','路径匹配','已运行 1 个命令，已读取 1 个文件，已启动 1 个子代理','rank.ts','核对排序','验证结果']
