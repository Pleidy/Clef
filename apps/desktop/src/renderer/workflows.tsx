import { confirmModal } from './confirm-dialog'
import { Fragment, useEffect, useState } from 'react'
import { ArrowRight, Button, Check, ChevronDown, ChevronRight, Copy, Info, Pencil, Plus, Tag, Trash2 } from '@clef/desktop-ui'
import type { TaskRoute, WorkflowPreset, WorkflowStep } from '../ports'
import { useModelCatalog } from './model-catalog'
import { useSetup } from './task'
import './workflows.css'

const api = window.clef
type CliStep = Extract<WorkflowStep, { actor: 'cli' }>
const providers: CliStep['provider'][] = ['codex', 'claude', 'gemini', 'agy', 'opencode', 'pi', 'dsh']
const supportsReadOnly = (provider: string) => provider !== 'gemini' && provider !== 'agy'
const blank = (): WorkflowStep => ({ id: crypto.randomUUID(), actor: 'master', title: '', prompt: '' })

function CliOptions({ step, route, change }: { step: CliStep; route?: TaskRoute; change(step: CliStep): void }) {
  const { models } = useModelCatalog(route, true)
  const efforts = models.find(m => m.id === step.model)?.efforts
  const value = step.modelProfile ? 'profile:' + step.modelProfile : step.model ? 'model:' + step.model : ''
  return <>
    <select aria-label="模型" value={value} onChange={e => {
      const key = e.target.value
      change({ ...step, modelProfile: key.startsWith('profile:') ? key.slice(8) : undefined,
        model: key.startsWith('model:') ? key.slice(6) : undefined, effort: undefined })
    }}>
      <option value="">默认模型</option>
      {!!route?.presets.length && <optgroup label="模型配置">{route.presets.map(p =>
        <option key={p.id} value={'profile:' + p.id}>{p.alias}</option>)}</optgroup>}
      {!!models.length && <optgroup label="可用模型">{models.map(m =>
        <option key={m.id} value={'model:' + m.id}>{m.label}</option>)}</optgroup>}
    </select>
    {!!efforts?.length && <select aria-label="推理强度" value={step.effort ?? ''}
      onChange={e => change({ ...step, effort: e.target.value || undefined })}>
      <option value="">默认强度</option>
      {efforts.map(effort => <option key={effort}>{effort}</option>)}
    </select>}
    <select aria-label="模式" value={step.mode} onChange={e => change({ ...step, mode: e.target.value as CliStep['mode'] })}>
      <option value="review">审查</option>
      <option value="analysis">分析</option>
      <option value="write">执行</option>
    </select>
    <select aria-label="执行权限" value={step.readOnly ? 'read-only' : 'profile'}
      onChange={e=>change({...step,readOnly:e.target.value==='read-only'})}>
      <option value="profile">跟随执行端配置</option>
      <option value="read-only" disabled={!supportsReadOnly(step.provider)}>只读</option>
    </select>
  </>
}

function Editor({ initial, items, close }: { initial: WorkflowPreset; items: WorkflowPreset[]; close(): void }) {
  const { setup, error } = useSetup()
  const [name, setName] = useState(initial.name)
  const [manual, setManual] = useState(initial.id || undefined)
  const [steps, setSteps] = useState(initial.steps)
  const [message, setMessage] = useState('')
  const slug = name.toLowerCase().replace(/[一-龥]/g, ch => ch.charCodeAt(0).toString(36))
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48)
  let suggestion = slug
  for (let n = 2; items.some(item => item.id === suggestion); n++) suggestion = slug.slice(0, 44) + '-' + n
  const id = manual ?? suggestion
  function move(index: number, to: number) {
    setSteps(steps.with(index, steps[to]).with(to, steps[index]))
  }
  async function save() {
    try {
      await api.workflowSave({ id, name, steps })
      close()
    } catch (e) { setMessage((e as Error).message) }
  }
  return <main className="workflows"><div>
    <header>
      <button onClick={close}>工作流</button><ChevronRight size={16}/>
      <h2 className="clip">{initial.id ? '编辑' : '新建'}：{name || '未命名工作流'}</h2>
      <span className="stretch"/>
      <Button onClick={close}>取消</Button><Button tone="primary" onClick={save}>保存工作流</Button>
    </header>
    {(message || error) && <p role="alert">{message || error}</p>}
    <section className="workflow-meta">
      <label>工作流名称<input value={name} placeholder="例如：提交前审查" onChange={e => setName(e.target.value)}/></label>
      <label>引用 ID<input value={id} readOnly={!!initial.id} placeholder="例如：pre-commit-review" onChange={e => setManual(e.target.value)}/></label>
    </section>
    <h2>执行步骤 <small>{steps.length} / 12</small></h2>
    {steps.map((step, i) => {
      const { id, title, prompt } = step
      const change = (next: WorkflowStep) => setSteps(steps.with(i, next))
      return <section className="workflow-step" key={id}>
        <b>{i + 1}</b>
        <div>
          <div className="workflow-fields">
            <input aria-label="步骤标题" placeholder="步骤标题" value={title} onChange={e => change({ ...step, title: e.target.value })}/>
            <select aria-label="执行者" value={step.actor === 'cli' ? step.provider : 'master'} onChange={e => {
              const provider = e.target.value as CliStep['provider'] | 'master'
              change(provider === 'master' ? { id, title, prompt, actor: 'master' } :
                { id, title, prompt, actor: 'cli', provider, mode: step.actor==='cli' ? step.mode : 'review',
                  readOnly: step.actor==='cli' && step.readOnly })
            }}>
              <option value="master">主会话（当前 AI）</option>
              {providers.map(provider => <option key={provider}>{provider}</option>)}
            </select>
            {step.actor === 'cli' && <CliOptions step={step} route={setup?.routes.find(r => r.id === step.provider)} change={change}/>}
          </div>
          <input aria-label="步骤指令" placeholder="用一句话说明这一步要做什么，例如：审查本次改动并列出阻塞问题" value={prompt}
            onChange={e => change({ ...step, prompt: e.target.value })}/>
        </div>
        <aside>
          <button aria-label="上移" disabled={!i} onClick={() => move(i, i - 1)}><ChevronDown style={{ transform: 'rotate(180deg)' }}/></button>
          <button aria-label="下移" disabled={i === steps.length - 1} onClick={() => move(i, i + 1)}><ChevronDown/></button>
          <button aria-label="删除步骤" disabled={steps.length === 1} onClick={() => setSteps(steps.toSpliced(i, 1))}><Trash2/></button>
        </aside>
      </section>
    })}
    <Button disabled={steps.length === 12} onClick={() => setSteps([...steps, blank()])}><Plus size={15}/>加一步</Button>
  </div></main>
}

export default function Workflows() {
  const [items, setItems] = useState<WorkflowPreset[]>([])
  const [draft, edit] = useState<WorkflowPreset>()
  const [copied, setCopied] = useState('')
  const [error, fail] = useState('')
  useEffect(() => {
    const reload = () => api.workflowsList().then(list => { setItems(list); fail('') }, e => fail(e.message))
    void reload()
    return api.onWorkflowsChanged(reload)
  }, [])
  async function copy(item: WorkflowPreset) {
    await navigator.clipboard.writeText('使用工作流 ' + item.name)
    setCopied(item.id)
    setTimeout(() => setCopied(''), 1600)
  }
  async function remove(item: WorkflowPreset) {
    if (!await confirmModal({ title: '确定删除工作流「' + item.name + '」？', confirmLabel: '删除', tone: 'danger' })) return
    try { await api.workflowDelete(item.id) } catch (e) { fail((e as Error).message) }
  }
  if (draft) return <Editor initial={draft} items={items} close={() => edit(undefined)}/>
  return <main className="workflows"><div>
    <header>
      <div className="stretch"><h1>工作流</h1><p>创建一次，在 Clef、Antigravity、Claude 和 Codex 中直接按名称引用。</p></div>
      <Button tone="primary" onClick={() => edit({ id: '', name: '', steps: [blank()] })}><Plus size={16}/>新建工作流</Button>
    </header>
    {error && <p role="alert">{error}</p>}
    {items.map(item => <section key={item.id}>
      <div className="workflow-name">
        <h2>{item.name}</h2><code>{item.id}</code>
        <Tag>{item.builtin ? '内置' : '自定义'} · {item.steps.length} 步</Tag>
      </div>
      <div className="workflow-flow">{item.steps.map((step, i) => <Fragment key={step.id}>
        {i > 0 && <ArrowRight size={14}/>}
        <span data-mode={step.actor === 'master' ? 'master' : step.mode} title={step.prompt}>
          {i + 1}. {step.actor === 'master' ? '主会话' : [step.provider, step.modelProfile || step.model].filter(Boolean).join(' · ')} · {step.title}
        </span>
      </Fragment>)}</div>
      <footer>
        <Button onClick={() => copy(item)}>{copied === item.id ? <><Check size={14}/>已复制</> : <><Copy size={14}/>复制引用</>}</Button>
        <Button tone="plain" onClick={() => edit(item.builtin ? { id: '', name: item.name + ' 副本', steps: item.steps } : item)}>
          <Pencil size={14}/>{item.builtin ? '复制并编辑' : '编辑'}
        </Button>
        {!item.builtin && <Button tone="danger" onClick={() => remove(item)}><Trash2 size={14}/>删除</Button>}
      </footer>
    </section>)}
    <div className="workflow-tip"><Info size={16}/><span>在 AI 会话中用 <code>agent_workflow</code> 查询工作流，或在终端运行 <code>clef workflow list</code> 查看列表。</span></div>
  </div></main>
}
