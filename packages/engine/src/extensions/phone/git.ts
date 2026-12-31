import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import type { FeatureProgress, PhoneGitAction, PhoneGitStatus } from '@clef/contracts'
import { checkout } from '@clef/orchestrator'
import { withRepository } from '@clef/workspace'
import type { openLedger } from '../../ledger.ts'
import { occupied } from '../../session-features/index.ts'
import { repository } from './repository.ts'

const execute = promisify(execFile)
const errors: Record<string,string> = {
  'invalid-branch': '分支名无效',
  'current-branch': '不能删除当前检出的分支',
  'no-branch': '当前为分离 HEAD，请先切换或新建分支',
  'switch-failed': '切换失败，请检查分支是否存在、已被检出或有未提交的改动',
  'create-failed': '新建分支失败，请检查分支名是否已存在',
  'merge-failed': '合并失败，请在电脑上检查工作区和冲突',
  'delete-failed': '只能安全删除已合并且未被检出的本地分支',
  'pull-failed': '拉取失败，请在电脑上检查上游分支、网络和工作区',
  'push-failed': '推送失败，请在电脑上检查远程仓库、网络和权限',
  'git-timeout': 'Git 操作超时，请在电脑上核对结果',
}

async function git(cwd: string, args: string[], failure: string) {
  const env = { ...process.env }
  for (const key of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR']) delete env[key]
  const network = args[0] === 'pull' || args[0] === 'push'
  const child = execute('git', args, {cwd, env:{...env,LC_ALL:'C',GIT_TERMINAL_PROMPT:'0'},
    timeout:network ? 45000 : 15000, maxBuffer:16*1024*1024})
  child.child.stdin?.end()
  try { return (await child).stdout.trimEnd() }
  catch (error) {
    // stderr and even the command line may include remote credentials.
    throw Error((error as {killed?:boolean}).killed ? 'git-timeout' : failure)
  }
}

async function status(root: string, managed: boolean, busy: boolean, control: boolean): Promise<PhoneGitStatus> {
  const [summary,refs] = await Promise.all([
    git(root,['--no-optional-locks','status','--porcelain=v2','--branch','-z'],'status-failed'),
    git(root,['for-each-ref','--format=%(refname)%09%(symref)','refs/heads','refs/remotes'],'status-failed'),
  ])
  const rows = summary.split('\0')
  const head = rows.find(line=>line.startsWith('# branch.head '))!.slice(14)
  const detached = head === '(detached)'
  const upstream = rows.find(line=>line.startsWith('# branch.upstream '))?.slice(18)
  const ab = rows.find(line=>line.startsWith('# branch.ab '))?.match(/\+(\d+) -(\d+)/)
  let changes = 0
  for (let i=0; i<rows.length; i++) {
    if (!rows[i] || rows[i].startsWith('# ')) continue
    changes++
    if (rows[i].startsWith('2 ')) i++ // the old path follows a rename record
  }
  const local: string[] = [], remote: string[] = []
  for (const line of refs.split('\n')) {
    const [ref, target] = line.split('\t')
    if (target) continue
    if (ref.startsWith('refs/heads/')) local.push(ref.slice(11))
    if (ref.startsWith('refs/remotes/')) remote.push(ref.slice(13))
  }
  return {branch:detached ? undefined : head,detached,upstream,ahead:Number(ab?.[1] ?? 0),
    behind:Number(ab?.[2] ?? 0),changes,local,remote,managed,busy,readable:true,writable:control && !busy}
}

async function write(root: string, action: PhoneGitAction) {
  async function validate(name: string) {
    if (name.startsWith('-') || await git(root,['check-ref-format','--branch',name],'invalid-branch') !== name)
      throw Error('invalid-branch')
  }
  if ('branch' in action) await validate(action.branch)
  switch (action.kind) {
    case 'gitSwitch': {
      let name = action.branch
      if (action.remote) {
        name = name.slice(name.indexOf('/')+1)
        await validate(name)
        await git(root,['switch','--track','-c',name,'refs/remotes/'+action.branch],'switch-failed')
      } else await git(root,['switch','--no-guess',name],'switch-failed')
      return name
    }
    case 'gitCreateBranch':
      await git(root,['checkout','-b',action.branch],'create-failed')
      return action.branch
    case 'gitDeleteBranch':
      if (await git(root,['branch','--show-current'],'delete-failed') === action.branch) throw Error('current-branch')
      await git(root,['branch','-d','--',action.branch],'delete-failed')
      break
    case 'gitMerge':
      await git(root,['merge','--no-edit','refs/heads/'+action.branch],'merge-failed')
      break
    case 'gitPull':
      await git(root,['pull','--no-edit'],'pull-failed')
      break
    case 'gitPush': {
      const branch = await git(root,['branch','--show-current'],'push-failed')
      if (!branch) throw Error('no-branch')
      await validate(branch)
      const upstream = await git(root,['for-each-ref','--format=%(upstream:remotename)%09%(upstream:remoteref)',
        'refs/heads/'+branch],'push-failed')
      const [remote,ref] = upstream.split('\t')
      await git(root,upstream ? ['push','--',remote,'HEAD:'+ref] : ['push','-u','origin',branch],'push-failed')
      break
    }
  }
}

export async function phoneGit(ledger: Awaited<ReturnType<typeof openLedger>>, action: PhoneGitAction,
    published: ()=>boolean, external: ()=>string|undefined, control: boolean, guard: ()=>void,
    changed?: (session:string,branch:string)=>void) {
  const plan = await ledger.serial(async () => {
    if (action.kind !== 'gitStatus') guard()
    const state = ledger.desktopState()
    const id = published() && state.sessions[action.session]?.attemptId
    const task = id ? state.tasks[state.attempts[id].taskId] : undefined
    const root = task ? checkout(task) : external()
    if (!root || !isAbsolute(root)) throw Error('无法访问会话仓库目录')
    const managed = task?.worktree ? task : Object.values(state.tasks).find(t=>t.worktree?.path===root)
    const review = managed && state.turns[state.attempts[managed.currentAttemptId].currentTurnId].merge
    const busy = occupied(state,root) || ledger.jobs.locked(root) || review==='conflict' || review==='ready' || (!task &&
      (ledger.admin.feed.snapshot().rows.some(r=>r.session===action.session && r.running) ||
        await ledger.admin.externalState(action.session)==='running'))
    if (action.kind==='gitStatus') return {root,managed:!!managed,busy}
    if (busy) throw Error('工作区正在使用，请稍后再试')
    if (action.kind==='gitMerge') {
      const source = Object.values(state.tasks).filter(t=>t.worktree?.branch===action.branch)
      if (source.length) {
        const repo = await repository(root)
        for (const t of source) {
          if (repo && (await repository(t.worktree!.project))?.root===repo.root)
            throw Error('受管任务分支请通过任务审阅流程合并')
        }
      }
    }
    const job = ledger.jobs.schedule(randomUUID(),action,root,async () => {
      const branch = await withRepository(root,()=>write(root,action))
      return {progress:{state:'completed',branch},update:branch && managed ? current=>{
        const task = current.tasks[managed.taskId]
        return [{type:'taskAdded',task:{...task,worktree:{...task.worktree!,branch}}}]
      } : undefined}
    })
    if (job.result.status!=='accepted') throw Error('工作区正在使用，请稍后再试')
    await ledger.store.commit(job.commit!,'control')
    job.start!()
    return {job:ledger.jobs.wait(root)!,ref:job.result.ref!}
  })
  if (plan.root!==undefined) return status(plan.root,plan.managed,plan.busy,control).catch(()=>{
    throw Error('无法读取 Git 状态，请确认会话目录是 Git 仓库')
  })
  // Recording a job result re-enters ledger.serial.
  await plan.job
  const progress: FeatureProgress = JSON.parse(await ledger.jobs.read(plan.ref))
  if (progress.state!=='completed') throw Error(errors[progress.reason!] ?? 'Git 操作失败，请在电脑上核对')
  if (progress.branch) changed?.(action.session,progress.branch)
  return {branch:progress.branch}
}
