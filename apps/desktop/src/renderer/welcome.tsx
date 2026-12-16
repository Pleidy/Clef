import { PanelResizer } from './layout'
import { useEffect, useState } from 'react'
import {
  ChevronRight, CornerUpLeft, GitBranch, GitFork, Layers, LockKeyhole, ShieldCheck, SquareTerminal, StatusDot, Tag, TreeNode,
} from '@clef/desktop-ui'
import { t } from './language'
import { MergeTag } from './tree'
import { useCompact } from './shell'

const atlas = () => t('Atlas 发布准备', 'Atlas release')
const timezone = () => t('修复时区偏移', 'Fix timezone offset')

export function WelcomeTree({ visible }: { visible: boolean }) {
  const compact = useCompact()
  const [expanded, set] = useState(true)
  const [current, show] = useState(true)
  const [agents, toggle] = useState(!compact)
  const [older, history] = useState(false)
  useEffect(() => { void window.clef.showTree(visible ? [] : null) }, [visible])
  return <div className="tree-scroll welcome-tree">
    <div className="tree-heading">{t('主会话', 'Master sessions')}<span className="stretch"/><Tag tone="accent">{t('示例', 'Example')}</Tag></div>
    <TreeNode level="master" title={atlas()} state="running" expanded={expanded} toggle={() => set(!expanded)} onClick={() => set(!expanded)}>
      <span className="source">Clef</span></TreeNode>
    {expanded && <>
      <div className="tree-run">
        <TreeNode level="run" title={t('Run 03  ·  导出修复', 'Run 03  ·  CSV fixes')} expanded={current} toggle={() => show(!current)} onClick={() => show(!current)}>1/4</TreeNode>
        {current && <>
          <div className="tree-child">
            <TreeNode level="child" title={timezone()} state="running" expanded={agents} toggle={() => toggle(!agents)} onClick={() => toggle(!agents)}/>
            {agents && <>
              <TreeNode level="agent" title={t('追踪日期转换', 'Trace date parsing')} state="completed"/>
              <TreeNode level="agent" title={t('检查夏令时', 'Review DST')} state="completed"/>
            </>}
          </div>
          <TreeNode level="child" title={t('更新导出文档', 'Update docs')} state="completed"><MergeTag/></TreeNode>
          <TreeNode level="child" title={t('校验日期格式', 'Check date format')} state="waiting"><Tag tone="unread">2</Tag></TreeNode>
          <TreeNode level="child" title={t('端到端回归', 'E2E regression')} state="queued"/>
        </>}
      </div>
      <div className="tree-run">
        <TreeNode level="run" title={t('Run 02  ·  导出预览', 'Run 02  ·  CSV preview')} expanded={older} toggle={() => history(!older)} onClick={() => history(!older)}>3/3</TreeNode>
        {older && <>
          <TreeNode level="child" title={timezone()} state="completed"><Tag>{t('已复用', 'Reused')}</Tag></TreeNode>
          <TreeNode level="child" title={t('更新导出文档', 'Update docs')} state="completed"/>
          <TreeNode level="child" title={t('校验日期格式', 'Check date format')} state="completed"/>
        </>}
      </div>
    </>}
    <div className="welcome-note">
      <b className="pref-row"><Layers size={15}/>{t('子会话可以复用', 'Reuse a child session')}</b>
      <p>{t('「修复时区偏移」在 Run 02 中已完成，主会话在 Run 03 中复用它继续修复导出问题。',
        'Fix timezone offset finished in Run 02. The master reused it in Run 03 to continue the export fix.')}</p>
    </div>
  </div>
}

export function WelcomePanel() {
  return <aside className="right-panel">
    <PanelResizer side="right"/>
    <div className="settings-nav-title"><b>{t('会话示例', 'Session example')}</b><span className="stretch"/><Layers size={16}/></div>
    <div className="panel-body example-panel">
      <section>
        <small>{t('主会话', 'Master session')}</small>
        <div className="pref-row"><span className="pref-icon tinted"><Layers size={16}/></span>
          <strong className="stretch">{atlas()}</strong><Tag>Clef</Tag></div>
        <div className="pref-row"><b className="stretch">{t('Run 03  ·  导出修复', 'Run 03  ·  CSV fixes')}</b>
          <small>{t('完成 1/4', '1/4 done')}</small></div>
        <div className="run-progress"><StatusDot state="completed"/><StatusDot state="running"/><StatusDot state="waiting"/><StatusDot state="queued"/></div>
      </section>
      <strong>{t('一次需求如何完成', 'How a request runs')}</strong>
      {([
        [Layers, t('主会话拆分需求', 'The master plans the work'),
          t('Clef 或外部主会话将同一需求下的子会话归入一个 Run。', 'Clef or an external master groups child sessions into a Run for each request.')],
        [SquareTerminal, t('子会话分别执行', 'Children do the work'),
          t('例如，codex 负责修复时区偏移，claude 同时更新文档。', 'For example, codex fixes the timezone offset while claude updates the docs.')],
        [GitFork, t('原生子代理只读', 'Native agents are read-only'),
          t('展开「修复时区偏移」，可查看 codex 内部的两个线程。', 'Expand Fix timezone offset to inspect the two threads inside codex.')],
        [CornerUpLeft, t('结果回传主会话', 'Results return to the master'),
          t('主会话汇总子会话的检查结果和待合并变更。', 'The master collects check results and changes awaiting merge.')],
      ] as const).map(([Icon, title, description]) => <div className="example-step" key={title}>
        <span className="pref-icon"><Icon size={16}/></span><b>{title}</b><p>{description}</p>
        {Icon === GitFork && <Tag><LockKeyhole size={12}/>{t('只读', 'Read-only')}</Tag>}
      </div>)}
    </div>
  </aside>
}

export function DispatchExample() {
  return <>
    <div className="pref-head"><h2>{t('派发预览', 'Dispatch preview')}</h2><small>{t('示例', 'Example')}</small></div>
    <div className="pref-row welcome-dispatch">
      <span className="pref-row"><Layers size={15}/>{atlas()}<ChevronRight size={13}/><b>Run 03</b><ChevronRight size={13}/><SquareTerminal size={15}/>{timezone()}</span>
      <span className="pref-row"><Tag>gpt-6.3-astra</Tag><Tag><ShieldCheck size={12}/>{t('完全访问', 'Full access')}</Tag>
        <Tag><GitBranch size={12}/>{t('工作树', 'Worktree')}</Tag></span>
    </div>
  </>
}
