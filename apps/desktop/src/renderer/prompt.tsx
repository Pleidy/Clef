import { Reveal } from './reading'
import { useContext, Suspense, useLayoutEffect, useRef, useState } from 'react'
import { Attachments, Check, ChevronDown, Copy, Markdown, Undo2, type Attachment, type Preview } from '@clef/desktop-ui'
import { t } from './language'

export function looksLikeMarkdown(text: string) {
  if (/\]\(file:\/\//i.test(text)) return true
  if (/^(?:#{1,6} | {0,3}```)/m.test(text)) return true
  const items = text.match(/^[ \t]*(?:-|\d+\.) /gm)
  if (items && items.length >= 2) return true
  return (text.includes('\n') || !!items) && /\*\*[^*\n]+\*\*|`[^`\n]+`/.test(text)
}

type TextProps = {
  text: string
  prefix?: string
  onLink?(href: string): void
  resolveFile?(token: string): string | undefined
  locale?: 'zh-CN' | 'en'
}

export function RichText({ text, actions, prefix, markdown = true, onLink = window.clef.openLink, resolveFile, locale }: TextProps & { markdown?: boolean; actions?: boolean }) {
  const body = useRef<HTMLDivElement>(null)
  const [pane, setPane] = useState(false)
  const [long, setLong] = useState(false)
  const [open, setOpen] = useState(false)
  const reveal = useContext(Reveal)
  useLayoutEffect(() => { if (reveal) setOpen(true) }, [reveal])
  useLayoutEffect(() => {
    const element = body.current!
    const pane = !!element.closest('.pane .turn-input')
    setPane(pane)
    const measure = () => setLong(element.scrollHeight > (pane ? parseFloat(getComputedStyle(element).lineHeight) * 2 : 160))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const heading = pane && !prefix && /^(?:#{1,6} )?([^。！？；，,.!?;\n\r]{1,24})\r?\n(?=\s*\S)/.exec(text)
  const title = heading && !/^([-*+] |\d+[、)]|\x60\x60\x60)/.test(heading[1]) ? heading : null
  const content = title ? text.slice(title[0].length).trimStart() : text
  const controls = long && <div className="rich-actions">
    <button aria-expanded={open} onClick={() => setOpen(!open)}>{open ? t('收起', 'Collapse') : t('展开全文', 'Show full text')}
      {pane && <ChevronDown size={13}/>}
    </button>
    {!actions && <button onClick={() => navigator.clipboard.writeText(text)}>{t('复制', 'Copy')}</button>}
  </div>
  return <div className="rich-text">
    {pane && (title || long) && <div className="prompt-heading">
      {title && <strong>{title[1].replace(/^\*\*(.+)\*\*$/, '$1')}</strong>}{controls}
    </div>}
    <div className={long && !open ? 'rich-fold' : undefined}>
      <div ref={body}>{prefix}{markdown ? <div className="du">
        <Suspense fallback={content}><Markdown text={content} {...{ onLink, resolveFile, locale }}/></Suspense>
      </div> : content}</div>
    </div>
    {!pane && controls}
  </div>
}

export function PromptActions({ text, rewind, reply }: { text: string; reply?: boolean; rewind?(): void }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useLayoutEffect(() => () => clearTimeout(timer.current), [])
  async function copy() {
    await navigator.clipboard.writeText(text)
    setCopied(true)
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopied(false), 1400)
  }
  return <div className={reply ? 'reply-copy' : 'prompt-actions'}>
    <button type="button" aria-label={reply ? t('复制回复', 'Copy reply') : t('复制', 'Copy')} onClick={copy}>
      {copied ? <Check size={15}/> : <Copy size={15}/>}
    </button>
    {rewind && <button type="button" aria-label={t('回退到此处', 'Undo to this point')} onClick={rewind}>
      <Undo2 size={16}/>
    </button>}
  </div>
}

export function UserPrompt({ attachments, preview, actions, rewind, ...props }: TextProps & {
  attachments?: Attachment[]; preview?: Preview; actions?: boolean; rewind?(): void
}) {
  return <>
    <div className="turn-input">
      {attachments && <Attachments files={attachments} preview={preview}/>}
      {props.text && <RichText {...props} actions={actions} markdown={looksLikeMarkdown(props.text)}/>}
    </div>
    {actions && <PromptActions text={props.text} rewind={rewind}/>}
  </>
}
