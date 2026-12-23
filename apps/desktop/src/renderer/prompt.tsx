import { Reveal } from './reading'
import { useContext, Suspense, useLayoutEffect, useRef, useState } from 'react'
import { Attachments, Check, Copy, Markdown, Undo2, type Attachment, type Preview } from '@clef/desktop-ui'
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

export function RichText({ text, prefix, markdown = true, onLink = window.clef.openLink, resolveFile, locale }: TextProps & { markdown?: boolean }) {
  const body = useRef<HTMLDivElement>(null)
  const [long, setLong] = useState(false)
  const [open, setOpen] = useState(false)
  const reveal = useContext(Reveal)
  useLayoutEffect(() => { if (reveal) setOpen(true) }, [reveal])
  useLayoutEffect(() => {
    const element = body.current!
    const measure = () => setLong(element.offsetHeight > 160)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return <div className="rich-text">
    <div className={long && !open ? 'rich-fold' : undefined}>
      <div ref={body}>{prefix}{markdown ? <div className="du">
        <Suspense fallback={text}><Markdown {...{ text, onLink, resolveFile, locale }}/></Suspense>
      </div> : text}</div>
    </div>
    {long && <div className="rich-actions">
      <button aria-expanded={open} onClick={() => setOpen(!open)}>{open ? t('收起', 'Collapse') : t('展开全部', 'Show all')}</button>
      <button onClick={() => navigator.clipboard.writeText(text)}>{t('复制', 'Copy')}</button>
    </div>}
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
      {props.text && <RichText {...props} markdown={looksLikeMarkdown(props.text)}/>}
    </div>
    {actions && <PromptActions text={props.text} rewind={rewind}/>}
  </>
}
