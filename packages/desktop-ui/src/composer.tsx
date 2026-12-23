import { useEffect, useLayoutEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode, type KeyboardEvent } from 'react'
import { ArrowUp, AtSign, AudioLines, ChevronDown, CircleAlert, Clock3, CornerDownLeft, FileText, ListEnd, Mic, Paperclip,
  Plus, SlidersHorizontal, Square, Trash2, X } from 'lucide-react'
import type { Execution, ProviderCapabilities } from '@clef/contracts'
import { allowedExecution, commandPrefix, pastedFiles, completion, draftFor, hasContent, projectPath, type Attachment, type Submission } from './drafts.ts'
import { labels, Surface, type Appearance } from './ui.tsx'
import { AccessChoice, ModelPanel } from './choice.tsx'
import { Attachments, type Preview } from './attachments.tsx'
import './composer.css'

export type { Attachment, Draft, Submission } from './drafts.ts'
export interface QueuedMessage {
  operationId: string
  prompt: string
  attachments?: string[]
}
export type QueueChange = { operationId: string; action: 'withdraw' | 'sendNow' }

export interface ComposerProps extends Appearance {
  sessionId: string
  preview?: Preview
  toolbar?: ReactNode
  beforeModel?: ReactNode
  hint?(prompt: string): ReactNode
  previewModel?(next: Execution): boolean
  evidence?: { score(model:string,effort?:string):ReactNode; card(model?:string,effort?:string):ReactNode }
  modelOptions?: { id:string; model:string; group:string }[]
  modelCatalog?: { loading: boolean; failed: boolean; builtin?: boolean; refresh(): void }
  continuation?: boolean
  compact?: boolean
  profiles?: { id: string; alias: string }[]
  onProfile?(id: string): void
  placeholder?: string
  sessions?: readonly { session: string; title: string; reused?: boolean }[]
  dispatchLabel?: string
  more?: ReactNode
  busy: boolean
  disconnected?: boolean
  autoFocus?: boolean
  execution?: Execution
  capabilities: (model?: string) => ProviderCapabilities
  onSubmit: (message: Submission) => Promise<void>
  onUpload?: (sessionId: string, file: File) => Promise<Attachment>
  findFiles?: (sessionId: string, query: string) => Promise<string[]>
  targets?: readonly { id: string; name: string }[]
  onTarget?: (id: string) => void
  queue?: readonly QueuedMessage[]
  onQueueChange?: (change: QueueChange) => Promise<void>
  runningChildren?: number
  onStop?: (sessionId: string) => void
  onDictate?: (sessionId: string) => Promise<string | void>
}

function QueueRow({ restore, item, onQueueChange, locale, steer }: Pick<ComposerProps, 'locale' | 'onQueueChange'> & { restore(): void; item: QueuedMessage; steer: boolean }) {
  const t = labels(locale)
  const [error, fail] = useState('')
  const [saving, setSaving] = useState(false)
  const operationId = item.operationId
  async function change(action: QueueChange, take = false) {
    setSaving(true)
    try {
      await onQueueChange!(action)
      if (take) restore()
      fail('')
    } catch (err) {
      fail(String(err))
    } finally {
      setSaving(false)
    }
  }
  return <div className="du-queue-item">
    <div className="du-row">
      <Clock3 />
      <span className="du-fill du-cut" title={item.prompt}>{item.prompt}</span>
      {item.attachments?.length ? <span title={item.attachments.join(', ')}><Paperclip /> {item.attachments.length}</span> : null}
      {onQueueChange && <>
        {steer && <button disabled={saving} onClick={() => change({ operationId, action: 'sendNow' })}><ArrowUp />{t('立即发送', 'Send now')}</button>}
        <button disabled={saving} onClick={() => change({ operationId, action: 'withdraw' }, true)}><CornerDownLeft />{t('取回修改', 'Edit in composer')}</button>
        <button disabled={saving} onClick={() => change({ operationId, action: 'withdraw' })}><Trash2 />{t('撤回', 'Withdraw')}</button>
      </>}
    </div>
    {error && <div role="alert" className="du-danger">{error}</div>}
  </div>
}

// Keep selection with the in-memory draft across page and session switches.
const selections = new WeakMap<ReturnType<typeof draftFor>, {
  text: string; start: number; end: number; direction: HTMLTextAreaElement['selectionDirection']; scroll: number
}>()

export default function Composer(props: ComposerProps) {
  return <SessionComposer key={props.sessionId} {...props} />
}

function SessionComposer({ sessionId, autoFocus, busy, disconnected, execution: initial, capabilities, onSubmit, onUpload, findFiles,
  preview, compact, toolbar, beforeModel, hint, evidence, modelOptions, modelCatalog, previewModel, continuation, onProfile, dispatchLabel, more, placeholder, sessions, targets, onTarget, queue, onQueueChange, runningChildren, onStop, onDictate, ...appearance }: ComposerProps) {
  const t = labels(appearance.locale)
  const store = draftFor(sessionId)
  const { draft, error, failures, uploading } = useSyncExternalStore(store.subscribe, store.read)
  const { prompt, references, attachments } = draft
  const selected = continuation ? (draft.configured ? draft.execution : initial) :
    initial && (initial.routeId !== draft.execution?.routeId || initial.profile !== draft.execution?.profile)
      ? initial : draft.execution ?? initial
  const caps = capabilities(selected?.model)
  // Only the current draft's permission choice overrides the selected profile or chat default.
  const approval = draft.approvalChoice
  const execution = allowedExecution(caps, initial && selected && !continuation && onProfile && caps.permissionModes?.includes('assisted')
    ? { ...selected, permissionMode: approval?.routeId === selected.routeId ? approval.mode : initial.permissionMode }
    : selected)
  const supports = (name: ProviderCapabilities['features'][number]) => caps.features.includes(name)
  const canAttach = !!onUpload && (supports('imageInput') || supports('fileInput'))
  const accepts = (image: boolean) => supports(image ? 'imageInput' : 'fileInput')
  const incompatible = attachments.some(a => !accepts(a.image))
  const input = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = input.current!
    const saved = selections.get(store)
    selections.delete(store)
    if (saved && el.value === saved.text) {
      el.setSelectionRange(saved.start, saved.end, saved.direction)
      el.scrollTop = saved.scroll
    }
    return () => {
      if (el.value) selections.set(store, { text: el.value, start: el.selectionStart, end: el.selectionEnd,
        direction: el.selectionDirection, scroll: el.scrollTop })
    }
  }, [store])
  const picker = useRef<HTMLInputElement>(null)
  const [drag, setDrag] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [recording, setRecording] = useState(false)
  const [plus, showPlus] = useState(false)
  const [menu, setMenu] = useState<ReturnType<typeof completion>>()
  const [matches, setMatches] = useState<string[]>()
  const [active, highlight] = useState(0)
  const listId = useId()
  const commands = caps.commands?.map(c => c.replace(/^\//, '')) ?? []
  const choice = menu?.kind === 'command' ? commands.filter(c => c.toLowerCase().startsWith(menu.query.toLowerCase())) : matches
  const agents = menu?.kind === 'file' ? targets?.filter(a => [a.id, a.name].some(value =>
    value.toLowerCase().startsWith(menu.query.toLowerCase()))) ?? [] : []
  const related = menu?.kind === 'file' ? sessions?.filter(s => !s.reused && s.session !== sessionId &&
    [s.title, s.session].some(value => value.toLowerCase().includes(menu.query.toLowerCase()))) ?? [] : []
  const options = [...agents.map(a => a.name), ...choice ?? [], ...related.map(s => s.title + ' (' + s.session + ')')]
  const suggest = sessions && !targets?.length ? t('引用子会话或文件', 'Reference a child session or file') : sessions ? t('委派执行端或引用文件、会话', 'Delegate or reference a file or session') :
    t('委派执行端或引用文件', 'Delegate or reference a file')
  const hasPlus = canAttach || !!findFiles || !!sessions?.length || !!targets?.length || !!commands.length
  const steer = busy && !draft.configured && supports('steer')
  const settingsId = useId()
  const showSend = hasContent(draft) || (!compact && (!busy || !toolbar))
  const ready = !disconnected && hasContent(draft) && !uploading && !store.read().failedUploads?.length && !incompatible
  useEffect(() => {
    if (menu?.kind !== 'file' || !findFiles) return
    let current = true
    findFiles(sessionId, menu.query).then(files => {
      if (current) setMatches(files.filter(projectPath))
    }, err => {
      if (current) { store.update({ error: String(err) }); setMenu(undefined) }
    })
    return () => { current = false }
  }, [sessionId, menu, findFiles, store])
  useEffect(() => {
    document.getElementById(listId + active)?.scrollIntoView({ block: 'nearest' })
  }, [listId, active])

  function edit(value: string, caret: number) {
    store.edit({ prompt: commandPrefix(value) })
    const token = completion(value, caret)
    setMenu((token?.kind === 'file' ? !!findFiles || !!sessions?.length || !!targets?.length : commands.length > 0) ? token : undefined)
    setMatches(undefined)
    highlight(0)
    showPlus(false)
  }
  function position(caret: number) {
    input.current!.focus()
    requestAnimationFrame(() => input.current?.setSelectionRange(caret, caret))
  }
  function trigger(char: '@' | '/') {
    const at = char === '/' ? 0 : input.current!.selectionStart
    const value = char === '@' && at && !/\s/.test(prompt[at - 1]) ? ' @' : char
    edit(prompt.slice(0, at) + value + (char === '/' && prompt ? ' ' : '') + prompt.slice(at), at + value.length)
    position(at + value.length)
  }
  function choose(index: number) {
    if (!menu || !options[index]) return
    const name = options[index]
    if (agents[index]) onTarget?.(agents[index].id)
    const insert = agents[index] ? '@' + agents[index].name + ' ' : menu.kind === 'command' ? '/' + name + ' ' : ''
    store.edit({ prompt: prompt.slice(0, menu.start) + insert + prompt.slice(menu.end),
      references: menu.kind === 'file' && !agents[index] ? [...new Set([...references, name])] : references })
    setMenu(undefined)
    position(menu.start + insert.length)
  }
  function send(mode: Submission['mode']) {
    if (!ready) return
    const command = draft.configured ? undefined : commands.find(c => prompt.trim().split(/\s+/)[0] === '/' + c)
    setMenu(undefined)
    showPlus(false)
    void store.submit({ ...draft, operationId: draft.operationId ?? crypto.randomUUID(), execution, sessionId, mode, command }, onSubmit)
    input.current?.focus()
  }
  async function retry(index: number) {
    const failure = failures[index]
    setRetrying(true)
    try {
      await onSubmit({ ...failure.draft, sessionId, execution: failure.draft.execution!, mode: failure.mode, command: failure.command })
      store.update({ failures: store.read().failures.filter(item => item !== failure) })
    } catch (error) {
      store.update({ failures: store.read().failures.map(item => item === failure ? { ...failure, error: String(error) } : item) })
    } finally { setRetrying(false) }
  }
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      if (menu || plus) event.preventDefault()
      setMenu(undefined)
      showPlus(false)
      return
    }
    if (menu && options.length) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        highlight((active + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length)
        return
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
        event.preventDefault()
        choose(active)
        return
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && (!dispatchLabel || event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      send(!busy ? 'send' : steer && !event.altKey && !event.metaKey ? 'steer' : 'queue')
    }
  }
  function add(files: FileList | File[]) {
    for (const file of files) {
      if (!onUpload || !accepts(file.type.startsWith('image/'))) {
        store.update({ error: t('当前模型不支持此附件', 'Unsupported attachment for this model') + ' · ' + file.name })
      } else void store.attach(file, f => onUpload(sessionId, f))
    }
    showPlus(false)
  }
  async function dictate() {
    input.current!.focus()
    setRecording(true)
    try {
      const text = await onDictate!(sessionId)
      if (text) store.edit({ prompt: store.read().draft.prompt + text })
    } catch (err) {
      store.update({ error: String(err) })
    } finally {
      setRecording(false)
    }
  }
  function configure(field: 'model' | 'effort' | 'permissionMode', value: string) {
    const next = { ...execution, [field]: value || undefined }
    const options = capabilities(next.model)
    if (field === 'model' && next.model !== execution.model) next.effort = undefined
    const resolved = allowedExecution(options, next)
    if (field === 'model' && previewModel?.(resolved)) return
    store.edit({ execution: resolved, configured: continuation,
      ...(field === 'permissionMode' && { approvalChoice: { routeId: next.routeId, mode: value } }) })
  }
  const settings = <>
    {!dispatchLabel && <>
      {beforeModel}
      {caps.models && <ModelPanel evidence={evidence} catalog={modelCatalog} options={modelOptions} models={caps.models} efforts={caps.efforts ?? []} model={execution.model} effort={execution.effort}
        change={configure} fast={execution.fast} toggle={supports('fast') ? () => store.edit({ configured: continuation, execution: { ...execution, fast: !execution.fast } }) : undefined}
        reset={() => {
          const next = { ...execution, model: initial?.model, effort: initial?.effort, fast: initial?.fast }
          if (!previewModel?.(next)) store.edit({ configured: continuation, execution: next })
        }}/>}
    </>}
    {!compact && <div className="du-fill"/>}
    {toolbar}
    {!dispatchLabel && caps.permissionModes?.length ? <AccessChoice values={caps.permissionModes} value={execution.permissionMode} change={v => configure('permissionMode', v)}/> : null}
  </>
  return <Surface className={compact ? 'du-composer du-compact' : 'du-composer'} {...appearance}>
    {queue?.length ? <div className="du-queue">
      <div className="du-heading"><ListEnd />{t('排队消息', 'Queued')} · {queue.length}</div>
      {queue.map(item => <QueueRow key={item.operationId} item={item} restore={() => {
        const value = [store.read().draft.prompt, item.prompt].filter(Boolean).join('\n')
        store.edit({ prompt: value })
        position(value.length)
      }} steer={steer} onQueueChange={onQueueChange} locale={appearance.locale} />)}
    </div> : null}
    {failures.map((failure, i) => <div className="du-alert" role="alert" key={i}>
      <CircleAlert /><span className="du-fill du-cut" title={failure.error}>{failure.error} · {failure.draft.prompt}</span>
      <button disabled={disconnected || retrying} onClick={() => retry(i)}>{t('重试', 'Retry')}</button>
      <button disabled={retrying} onClick={() => store.restore(i)}>{hasContent(draft) ? t('追加到草稿', 'Append to draft') : t('放回输入框', 'Return to composer')}</button>
    </div>)}
    {(error || incompatible) && <div className="du-alert" role="alert">
      <CircleAlert /><span className="du-fill">{error || t('当前模型不支持已选附件，请切换模型或移除附件。', 'Change model or remove unsupported attachments.')}</span>
      {error && <button aria-label={t('关闭', 'Close')} onClick={() => store.update({ error: undefined })}><X /></button>}
    </div>}
    <div className={'du-entry' + (drag ? ' du-drag' : '')} onDragOver={e => {
        if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDrag(true) }
      }} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false) }}
      onDrop={e => { e.preventDefault(); setDrag(false); add(e.dataTransfer.files) }}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) { showPlus(false); setMenu(undefined) } }}
      onKeyDown={e => { if (e.key === 'Escape') showPlus(false) }}>
      {hint?.(prompt)}
      {menu && <div role="listbox" id={listId} className="du-pop du-scroll" aria-label={t('补全', 'Suggestions')}>
        <div className="du-muted">{menu.kind === 'file' ? targets?.length || sessions ? suggest : t('项目文件', 'Project files') : t('执行端命令', 'Provider commands')}</div>
        {!options.length && <div>{choice || !findFiles ? t('没有匹配项', 'No matches') : t('搜索中…', 'Searching…')}</div>}
        {options.map((value, i) => <button role="option" type="button" aria-selected={i === active} key={agents[i] ? '@' + agents[i].id : 'file/' + value} id={listId + i}
          onMouseDown={e => e.preventDefault()} onClick={() => choose(i)}>
          {agents[i] || i >= options.length - related.length ? <AtSign /> : menu.kind === 'file' ? <FileText /> : '/'}<span className="du-fill du-cut">{value}</span>
          {agents[i] && <span className="du-muted">{t('执行端', 'Provider')} · {agents[i].id}</span>}
          {i >= options.length - related.length && <span className="du-muted">{t('会话', 'Session')}</span>}
          {i === active && <CornerDownLeft />}
        </button>)}
      </div>}
      {plus && <div className="du-pop">
        {canAttach && <button onClick={() => { showPlus(false); picker.current!.click() }}><Paperclip />{t('添加附件', 'Attach files')}</button>}
        {(findFiles || !!sessions?.length || !!targets?.length) && <button onClick={() => trigger('@')}><AtSign />
          {targets?.length || sessions ? suggest : t('引用项目文件', 'Reference project file')}</button>}
        {more}

        {!!commands.length && <button onClick={() => trigger('/')}><SlidersHorizontal />{t('执行端命令', 'Provider commands')}</button>}
      </div>}
      {canAttach && <input type="file" hidden ref={picker} multiple accept={!supports('fileInput') ? 'image/*' : undefined}
        onChange={e => { add(e.target.files!); e.target.value = '' }} />}
      {!!(references.length || uploading) && <div className="du-row du-tags">
        {references.map(path => <button key={path} title={path} onClick={() => store.edit({ references: references.filter(f => f !== path) })}>
          <AtSign /><span className="du-cut">{path}</span><X /></button>)}
        {!!uploading && <span className="du-muted" role="status">{t('上传中', 'Uploading')} · {uploading}</span>}
      </div>}
      <Attachments files={attachments} preview={preview} remove={i => store.edit({ attachments: attachments.filter((_, n) => i !== n) })}/>
      {store.read().failedUploads?.map((file,i) => <div className="du-alert" key={i}>
        <span className="du-fill du-cut">{file.name} · {t('上传失败','Upload failed')}</span>
        <button disabled={!onUpload || !accepts(file.type.startsWith('image/'))} onClick={() => { store.removeFailed(i); void store.attach(file, f => onUpload!(sessionId, f)) }}>{t('重试','Retry')}</button>
        <button aria-label={t('移除','Remove')} onClick={() => store.removeFailed(i)}><X/></button>
      </div>)}
      <textarea autoFocus={autoFocus} ref={input} rows={1} aria-label={t('消息', 'Message')} placeholder={drag ? t('松开添加附件', 'Drop files here') :
        placeholder ?? (dispatchLabel ? t('输入任务描述，@ 引用文件…', 'Describe the task, @ to reference files…') : toolbar ? t('追加指令，@ 引用文件或会话…', 'Add instructions, @ to reference a file or session…') : targets?.length
        ? t('输入消息，@ 委派执行端或引用文件…', 'Type a message, @ to delegate or reference files…') : t('输入消息…', 'Write a message…'))}
        value={prompt} onChange={e => edit(e.target.value, e.target.selectionStart)} onKeyDown={keyDown}
        aria-controls={menu ? listId : undefined} aria-activedescendant={menu && options[active] ? listId + active : undefined}
        onPaste={e => {
          const data = e.clipboardData
          const plain = data.getData('text/plain')
          let text = plain
          if (!plain && data.files.length && data.types.includes('text/html')) {
            const template = document.createElement('template')
            template.innerHTML = data.getData('text/html')
            template.content.querySelectorAll('style,script').forEach(node => node.remove())
            template.content.querySelectorAll('tr,br,p').forEach(node => node.after('\n'))
            template.content.querySelectorAll('td:not(:last-child),th:not(:last-child)').forEach(node => node.after('\t'))
            text = template.content.textContent?.trim() ?? ''
          }
          const files = pastedFiles([...data.files], text)
          const large = text && accepts(false) && onUpload && new Blob([text]).size > 32 * 1024
          if (e.clipboardData.files.length || large) {
            e.preventDefault()
            if (files.length) add(files)
            if (large && onUpload) void store.attach(new File([text], t('粘贴文本.txt','Pasted text.txt'), { type: 'text/plain' }), f => onUpload(sessionId, f))
            else if (text) {
              const el = e.currentTarget
              edit(prompt.slice(0, el.selectionStart) + text + prompt.slice(el.selectionEnd), el.selectionStart + text.length)
            }
          }
        }} />
      <div className="du-row du-toolbar">
        {hasPlus && <button className="du-icon du-add" aria-label={t('添加', 'Add')} aria-expanded={plus}
          onClick={() => { setMenu(undefined); showPlus(!plus) }}><Plus /></button>}
        {!compact && settings}
        {onDictate && (!compact || !showSend) && <button disabled={recording} className="du-icon" aria-label={t('语音输入', 'Dictate')}
          title={t('使用系统听写', 'Use system dictation')} onClick={dictate}><Mic /></button>}
        {compact && <>
          <button className="du-settings-toggle" aria-label={t('会话选项', 'Session options')} title={t('执行端、模型与权限', 'Provider, model and permissions')} popoverTarget={settingsId}>
            {!showSend && <AudioLines/>}<ChevronDown/>
          </button>
          <div className="du-settings" id={settingsId} popover="auto">{settings}</div>
        </>}
        {busy && onStop && supports('interrupt') && <button className={runningChildren ? 'du-danger' : 'du-icon du-danger'} aria-label={runningChildren ? undefined : t('停止', 'Stop')} onClick={() => onStop(sessionId)}>
          {runningChildren ? t('停止（含 ' + runningChildren + ' 个子会话）','Stop (including ' + runningChildren + ' children)') : <Square />}</button>}
        {busy && showSend && <button className={steer ? 'du-icon' : 'du-icon du-send'} aria-label={t('排队', 'Queue')} title={t('排队', 'Queue')}
          disabled={!ready} onClick={() => send('queue')}><ListEnd /></button>}
        {showSend && (!busy || steer) && <button className={dispatchLabel ? 'du-primary' : 'du-icon du-send'}
          title={steer ? t('插话', 'Steer') : undefined} aria-label={dispatchLabel ?? (steer ? t('插话', 'Steer') : t('发送', 'Send'))} disabled={!ready} onClick={() => send(steer ? 'steer' : 'send')}>
          <ArrowUp />{dispatchLabel}</button>}
      </div>
    </div>
  </Surface>
}
