import { useEffect, useState } from 'react'
import type { FeatureProgress, GitAction, SearchHit, SessionInfo } from '@clef/contracts'
import type { SessionRow } from '../ports'
import { Export } from './export'
import { Files } from './files'
import { Icon, showDialog } from './ui'
import { t } from './language'
import { useTask } from './actions'
import { isLive } from './model'
import './management.css'

const api = window.clef
type Turn = SessionInfo['turns'][number]
type Page = 'manage' | 'files' | 'git' | 'export' | 'search'
export type Tool = { page: Page; row?: SessionRow; query?: string; hit?: SearchHit; searchSession?: string }
export type Flags = { folder?: string; name?: string; pinned?: boolean; archived?: boolean }

function Git({ sessionId, turn }: { sessionId: string; turn: Turn }) {
  const [branch, setBranch] = useState(turn.published?.branch ?? '')
  const [text, setText] = useState('')
  const [prepared, setPrepared] = useState<FeatureProgress>()
  const [result, setResult] = useState<FeatureProgress>()
  const { busy, run, message } = useTask()
  const skipped = prepared?.files ?? result?.files
  const published = result?.hash ? result : turn.published
  function perform(git: GitAction) {
    return run(async () => {
      const reply = await api.turnGit(sessionId, turn.turnId, git)
      setResult(reply)
      if (reply.state !== 'completed') {
        const reasons: Record<string, string> = {
          'workspace-busy': t('工作区正在使用，请稍后再试。', 'Workspace busy. Try again later.'),
          'skipped-files': t('本轮只有疑似密钥文件，没有可自动提交的改动。', 'Only potential key files were found. Nothing can be committed automatically.'),
          'no-changes': t('此轮没有可提交的改动。', 'No changes to commit in this turn.'),
          'commit-failed': t('提交失败，请检查分支、Git 身份和暂存区冲突。', 'Check the branch, Git identity and staged changes.'),
          'push-failed': t('推送失败，请检查 origin 和访问权限。', 'Push failed. Check origin and access.'),
          'missing-gh': t('请先安装并登录 GitHub CLI。', 'Install and sign in to GitHub CLI first.'),
          'pr-failed': t('PR 创建失败，请核对 gh 登录状态和目标分支。', 'Check GitHub CLI access and the target branch.'),
        }
        return reply.state === 'unknown' ? t('结果待核对，请先检查仓库。', 'Check the repository before retrying.') :
          reasons[reply.reason ?? ''] ?? reply.reason ?? t('操作失败', 'Operation failed')
      }
      if (git.action === 'prepare') {
        setPrepared(reply)
        setBranch(reply.branch || '')
      }
      if (git.action === 'generate' && reply.message) setText(reply.message)
    })
  }
  useEffect(() => { if (!turn.published) void perform({ action: 'prepare' }) }, [])
  return <fieldset disabled={busy}>
    {skipped?.length && <pre className="amber">{t('以下文件可能包含密钥，已跳过。如有需要，请自行提交。', 'Potential key files were skipped. Commit them manually if needed.') + '\n' + skipped.join('\n')}</pre>}
    {published ? <>
      <div className="row"><Icon name="branch"/><strong>{published.branch}</strong>
        <code>{published.hash?.slice(0, 12)}</code>
        <span className="completed">{published.pushed ? t('已推送', 'Pushed') : t('已提交', 'Committed')}</span></div>
      {published.prUrl ? <code className="saved">{published.prUrl}</code> : <div className="row">
        {!published.pushed && <button onClick={() => perform({ action: 'push' })}>{t('推送到 origin', 'Push to origin')}</button>}
        <button className="accent" onClick={() => perform({ action: 'pr' })}>
          {published.pushed ? t('创建 PR', 'Create PR') : t('推送并创建 PR', 'Push and create PR')}</button>
        {result?.failedStep && <button onClick={() => perform({ action: 'retry' })}>{t('重试失败步骤', 'Retry failed step')}</button>}
      </div>}
    </> : prepared ? <form onSubmit={e => { e.preventDefault(); void perform({ action: 'submit', branch, message: text }) }}>
      <p>{t('仅提交本轮补丁。输入新分支名将创建并切换分支。提交后可推送和创建 PR。', 'Only this turn’s changes will be committed. Enter a new branch name to create and switch branches. Push or open a PR after committing.')}</p>
      <label>{t('分支', 'Branch')}<input required value={branch} onChange={e => setBranch(e.target.value)}/></label>
      <label>{t('提交说明', 'Commit message')}<textarea rows={4} required value={text} onChange={e => setText(e.target.value)}/></label>
      {prepared.identityMissing && <p className="amber">{t('请先配置 Git 用户名和邮箱。', 'Configure your Git name and email first.')}</p>}
      {!prepared.hasGh && <p>{t('未检测到 gh，创建 PR 需要 GitHub CLI。', 'GitHub CLI is required to open a PR.')}</p>}
      <div className="row">
        <button type="button" onClick={() => perform({ action: 'generate' })}>{t('生成提交说明', 'Generate message')}</button>
        <button className="accent" disabled={!branch.trim() || !text.trim()}>{t('提交本轮改动', 'Commit changes')}</button>
      </div>
    </form> : !busy && <button onClick={() => perform({ action: 'prepare' })}>{t('重新检查', 'Check again')}</button>}
    <output>{busy ? t('正在处理…', 'Working…') : message}</output>
  </fieldset>
}

export default function Workspace({ tool, rows, flags, change, remove, close, openTask }: {
  tool: Tool; rows: SessionRow[]; flags: Flags; change(flags: Flags): void; remove(id:string, external:boolean):void; close(): void
  openTask(runId: string, session: string): void
}) {
  const { row, hit } = tool
  const [page, select] = useState(tool.page)
  const [info, setInfo] = useState<SessionInfo>()
  const [turnId, setTurn] = useState(hit?.turnId ?? row?.turnId)
  const [title, setTitle] = useState(row?.title ?? '')
  const { busy, run, message } = useTask()
  useEffect(() => {
    if (row) void run(async () => { setInfo(await api.sessionInfo(row.session)) })
  }, [])
  const turn = info?.turns.find(t => t.turnId === turnId)
  const tabs = [
    ['manage', t('会话管理', 'Manage')], ['files', t('项目文件', 'Files')],
    ['git', t('提交与 PR', 'Commit & PR')], ['export', t('导出', 'Export')],
  ] as const
  const active = rows.filter(r => r.run === row?.run && isLive(r))
  return <dialog className="management tools" ref={showDialog} onCancel={close} aria-label={row?.title || t('全文搜索', 'Full-text search')}>
    <header className="row"><h2 className="clip">{row?.title ?? t('全文搜索', 'Full-text search')}</h2>
      <span className="stretch"/><button aria-label={t('关闭', 'Close')} onClick={close}><Icon name="close"/></button></header>
    {row && turnId && <>
      <p className="clip" title={row.projectId}>{row.projectId}</p>
      <nav className="row">{tabs.map(([key, label]) =>
        <button key={key} aria-pressed={page === key} onClick={() => select(key)}>{label}</button>)}</nav>
      {info && page !== 'export' && <div className="row"><label>{t('轮次', 'Turn')}
        <select value={turnId} onChange={event => setTurn(event.target.value)}>
          {info.turns.map((turn, i) => <option key={turn.turnId} value={turn.turnId}>
            {i + 1} · {turn.input.slice(0, 60) || turn.status}</option>)}
        </select></label></div>}
      {page === 'manage' && <>
        {info && !info.projectId && <details>
          <summary>{t('转为项目', 'Convert to project')}</summary>
          <form onSubmit={event => {
            event.preventDefault()
            const fields = new FormData(event.currentTarget)
            void run(async () => {
              const result = await api.sessionAction({ kind: 'convertProject', sessionId: row.session,
                name: String(fields.get('name')).trim(), path: String(fields.get('path')).trim() || undefined,
                initGit: fields.has('git') })
              if (result.state === 'completed') { close(); return }
              return result.reason === 'project-exists' ? t('目标目录已存在，请填写新路径。', 'Choose a new directory.') :
                result.reason ?? t('结果待核对', 'Result unknown')
            })
          }}>
            <label>{t('项目名称', 'Project name')}<input name="name" required defaultValue={row.title}/></label>
            <label>{t('新目录', 'New folder')}<input name="path" placeholder={t('绝对路径，留空使用默认项目目录', 'Absolute path, or leave blank for default location')}/></label>
            <label><input type="checkbox" name="git"/>{t('初始化 Git', 'Initialize Git')}</label>
            <p>{t('迁移临时目录，保留聊天记录和检查点。', 'Move the temporary folder and retain history and checkpoints.')}</p>
            <button className="accent" disabled={busy}>{t('转为项目', 'Convert to project')}</button>
          </form>
        </details>}
        {turn && <details open={!!hit}><summary>{t('本轮内容', 'Turn details')}</summary>
          <pre>{turn.input}</pre><pre>{turn.outcome?.summary}</pre>
          {hit && turnId === hit.turnId && <p>{hit.before}<mark>{hit.match}</mark>{hit.after}</p>}
        </details>}
        <form onSubmit={e => {
          e.preventDefault()
          void run(async () => {
            const reply = await api.nameSession(row.session, title.trim())
            if (reply.status !== 'accepted') return t('重命名失败', 'Rename failed')
            change({ ...flags, name:undefined })
            close()
          })
        }}>
          <label>{t('会话名称', 'Session name')}<input maxLength={80} value={title} onChange={e => setTitle(e.target.value)} required/></label>
          <div className="row"><button className="accent" disabled={busy || !title.trim() || title.trim() === row.title}>{t('重命名', 'Rename')}</button>
              <button type="button" onClick={() => change({ ...flags, pinned: !flags.pinned })}>
                {flags.pinned ? t('取消置顶', 'Unpin') : t('置顶', 'Pin')}</button>
              <button type="button" onClick={() => change({ ...flags, archived: !flags.archived })}>
                {flags.archived ? t('取消归档', 'Unarchive') : t('归档', 'Archive')}</button>
              <span className="stretch"/>
              <button className="failed" disabled={busy} type="button" onClick={()=>remove(row.session,false)}>{t('删除','Delete')}</button>
          </div>
        </form>
        {info && info.attemptId === row.attempt && <details>
          <summary>{t('运行管理', 'Manage run')} · {info.runId}</summary>
          {active.length ? <>
            <p>{t('将停止本次运行下的所有会话和子任务。', 'Stops all sessions and child tasks in this run.')}
              {info.runId === row.run && t('当前活动会话', ' Active sessions') + ' · ' + active.map(r => r.title).join('、')}</p>
            <button className="failed" disabled={busy} onClick={() => run(async () => {
              const result = await api.taskAction({ kind: 'stop', target: { runId: info.runId } })
              if (result.status === 'accepted') close()
              else return result.status === 'rejected' ? result.reason : t('待核对', 'Unconfirmed')
            })}>{t('停止整次运行', 'Stop entire run')}</button>
          </> : <>
            <button disabled={busy} onClick={() => run(async () => {
              const result = await api.taskAction({ kind: 'finishRun', runId: info.runId })
              if (result.status === 'rejected') return result.reason
              return result.status === 'accepted' && result.state === 'completed'
                ? t('已结案，发送新消息可重开。', 'Closed. Send a message to reopen.') : t('仍有未完成任务', 'Unfinished tasks remain')
            })}>{t('结案', 'Finish run')}</button>
            <form className="row" onSubmit={e => {
              e.preventDefault()
              const prompt = String(new FormData(e.currentTarget).get('prompt'))
              const runId = prompt.slice(0, 48) + ' · ' + crypto.randomUUID().slice(0, 6)
              void run(async () => {
                const result = await api.taskAction({ kind: 'continue', sessionId: row.session, runId, runTitle: prompt.slice(0, 48), prompt })
                if (result.status === 'accepted') { close(); openTask(runId, row.session) }
                else return result.status === 'rejected' ? result.reason : t('待核对', 'Unconfirmed')
              })
            }}>
              <input className="stretch" required name="prompt" placeholder={t('新需求', 'New request')}/>
              <button disabled={busy}>{t('沿用会话开始新需求', 'Start another run in this session')}</button>
            </form>
          </>}
        </details>}
      </>}
      {page === 'git' && turn && <Git key={turnId} sessionId={row.session} turn={turn}/>}
      {page === 'files' && <Files key={turnId} row={row} target={{ sessionId: row.session, turnId }} initial={hit?.turnId === turnId ? hit.path : undefined}/>}
      {page === 'export' && <Export sessionId={row.session}/>}
      <output>{message}</output>
    </>}
  </dialog>
}
