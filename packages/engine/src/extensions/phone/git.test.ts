import { execFileSync } from 'node:child_process'
import { mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { PhoneGitStatus, type PairedDevice, type PhoneGitAction } from '@clef/contracts'
import { transition } from '@clef/orchestrator'
import { withRepository } from '@clef/workspace'
import { openLedger } from '../../ledger.ts'
import { mobileActions } from './actions.ts'

function git(cwd:string,...args:string[]) {
  return execFileSync('git',args,{cwd,encoding:'utf8',timeout:15000,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}}).trim()
}

async function setup(dir:string, worktree=false) {
  const project=join(dir,'repo')
  git(dir,'init','-q','-b','main',project)
  git(project,'config','user.name','Test')
  git(project,'config','user.email','test@example.org')
  git(project,'commit','-q','--allow-empty','-m','initial')
  const root=worktree?join(dir,'tree'):project
  if(worktree)git(project,'worktree','add','-q','-b','task',root)
  const ledger=await openLedger(dir)
  const state=ledger.desktopState()
  const start=transition(state,{type:'dispatch',operationId:'start',taskId:'task',runId:'run',name:'Git',
    attemptId:'a',sessionId:'s',turnId:'turn',input:'test',workspaceId:project,execution:{routeId:'codex'},
    ...(worktree && {worktree:{project,path:root,branch:'task'}})},1)
  Object.assign(state,start.state,{effects:{}})
  Object.assign(state.turns.turn,{endedAt:2,status:'ended',checkpoint:'none'})
  const device:PairedDevice={deviceId:'phone',generation:1,host:'host',status:'active',name:'Phone',access:'control'}
  const row={session:'s',attempt:'a',provider:'codex',state:'succeeded',title:'任务',run:'run'}
  const changed=vi.fn()
  let result=''
  const run=mobileActions(ledger,device,()=>true,new Map([['s',row]]),()=>({projects:[],profiles:[]}),
    frame=>{if(frame.type==='phone.result')result=frame.data},dir,undefined,undefined,undefined,undefined,undefined,undefined,changed)
  async function call(action:PhoneGitAction,version=40) {
    await run({type:'phone.action',request:'r',action},version)
    return JSON.parse(result)
  }
  return {ledger,project,root,device,changed,call}
}

const query={kind:'gitStatus',session:'s'} as const
const create={kind:'gitCreateBranch',session:'s',branch:'feature/mobile'} as const
it('scopes v40 writes to control devices and rejects invalid refs, current deletion and occupied checkouts',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(),'clef-phone-git-'))
  const {ledger,root,device,call}=await setup(dir.path)
  try {
    expect((await call(create,39)).error).toContain('升级')
    device.access='readOnly'
    expect(PhoneGitStatus.parse(await call(query))).toMatchObject({branch:'main',local:['main'],writable:false,readable:true})
    expect((await call(create)).error).toContain('仅可查看')
    device.access='control'
    expect((await call({...create,branch:'--orphan'})).error).toContain('分支名无效')
    expect((await call({...create,branch:'bad..name'})).error).toContain('分支名无效')
    expect((await call({kind:'gitDeleteBranch',session:'s',branch:'main'})).error).toContain('当前')
    ledger.desktopState().turns.turn.checkpoint='pending'
    expect(await call(query)).toMatchObject({busy:true,writable:false})
    expect((await call(create)).error).toContain('工作区正在使用')
    ledger.desktopState().turns.turn.checkpoint='committed'
    const pending=await withRepository(root,async()=>{
      const write=call(create)
      await vi.waitFor(()=>expect(ledger.jobs.locked(root)).toBe(true))
      expect((await call(create)).error).toContain('工作区正在使用')
      return {write}
    })
    expect(await pending.write).toEqual({branch:create.branch})
    expect(git(root,'branch','--show-current')).toBe(create.branch)
  } finally {await ledger.close()}
})

it('switches the actual managed checkout, journals its HEAD and keeps task merges in review',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(),'clef-phone-tree-'))
  const {ledger,project,root,call,changed}=await setup(dir.path,true)
  try {
    expect(await call(query)).toMatchObject({managed:true,branch:'task'})
    expect((await call({kind:'gitMerge',session:'s',branch:'task'})).error).toContain('审阅')
    expect(await call(create)).toEqual({branch:create.branch})
    expect(ledger.desktopState().tasks.task.worktree?.branch).toBe(create.branch)
    expect(changed).toHaveBeenCalledWith('s',create.branch)
    expect(await call({kind:'gitSwitch',session:'s',branch:'task'})).toEqual({branch:'task'})
    expect(ledger.desktopState().tasks.task.worktree?.branch).toBe('task')
    expect(git(project,'branch','--show-current')).toBe('main')
    git(root,'switch','-q','--detach')
    expect(await call(query)).toMatchObject({detached:true,managed:true})
  } finally {await ledger.close()}
})

it('tracks remote branches, reports changes, pulls, merges and never returns remote credentials',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(),'clef-phone-remote-'))
  const {ledger,root,call}=await setup(dir.path)
  try {
    const remote=join(dir.path,'remote.git')
    git(dir.path,'init','-q','--bare','-b','main',remote)
    git(root,'remote','add','origin',remote)
    expect(await call({kind:'gitPush',session:'s'})).toEqual({})
    expect(await call({kind:'gitPull',session:'s'})).toEqual({})
    git(root,'push','-q','origin','HEAD:refs/heads/topic')
    writeFileSync(join(root,'new.txt'),'change')
    expect(await call(query)).toMatchObject({upstream:'origin/main',remote:['origin/main','origin/topic'],changes:1,ahead:0,behind:0})
    expect(await call({kind:'gitSwitch',session:'s',remote:true,branch:'origin/topic'})).toEqual({branch:'topic'})
    expect(await call(query)).toMatchObject({branch:'topic',upstream:'origin/topic'})
    expect(await call({kind:'gitSwitch',session:'s',branch:'main'})).toEqual({branch:'main'})
    expect(await call({kind:'gitMerge',session:'s',branch:'topic'})).toEqual({})
    expect(await call({kind:'gitDeleteBranch',session:'s',branch:'topic'})).toEqual({})
    git(root,'remote','set-url','origin',join(dir.path,'user:secret@missing.git'))
    const failed=await call({kind:'gitPush',session:'s'})
    expect(failed.error).toContain('推送失败')
    expect(failed.error).not.toContain('secret')
  } finally {await ledger.close()}
})
