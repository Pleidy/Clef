import { createElement, lazy, memo, Suspense, useMemo, useState, type ReactNode } from 'react'
import { Check, ChevronDown, ChevronUp, Copy } from 'lucide-react'
import { marked, type MarkedToken, type Token } from 'marked'
import { Lines } from './lines.tsx'
import { VirtualList } from './virtual.tsx'
import { labels, type Appearance } from './ui.tsx'
import './markdown.css'

const Highlight = lazy(() => import('./highlight.tsx'))
type Options = Pick<Appearance, 'locale'> & { onLink?: (href: string) => void }

function Code({ text, language, locale }: Options & { text: string; language: string }) {
  const t = labels(locale)
  const [expanded, expand] = useState(false)
  const [copy, setCopy] = useState<'ok' | 'failed'>()
  const lines = useMemo(() => text.split('\n'), [text])
  const name = language || t('纯文本', 'Plain text')
  async function copyAll() {
    try {
      await navigator.clipboard.writeText(text)
      setCopy('ok')
    } catch {
      setCopy('failed')
    }
    setTimeout(() => setCopy(undefined), 1500)
  }
  return <div className="du-code">
    <header className="du-row du-muted"><span className="du-fill">{name}</span>
      <button onClick={copyAll}>{copy === 'ok' ? <Check /> : <Copy />}
        {copy === 'ok' ? t('已复制', 'Copied') : copy === 'failed' ? t('复制失败', 'Copy failed') : t('复制', 'Copy')}
      </button>
    </header>
    <Lines label={name} count={lines.length} limit={expanded ? 24 : 10} render={i =>
      <><i aria-hidden="true">{i + 1}</i><code>{language ?
        <Suspense fallback={lines[i]}><Highlight text={lines[i]} language={language} /></Suspense> : lines[i]}</code></>} />
    {lines.length > 10 && <button className="du-fold" aria-expanded={expanded} onClick={() => expand(!expanded)}>
      {expanded ? <ChevronUp /> : <ChevronDown />}{expanded ? t('收起', 'Collapse') : t('展开', 'Expand')}
      {t(`共 ${lines.length} 行`, `${lines.length} lines`)}
    </button>}
  </div>
}

// Build React nodes directly. Raw HTML is text and image bytes come only from artifacts.
function tokens(nodes: Token[], options: Options): ReactNode {
  const nested = (children: Token[]) => tokens(children, options)
  return (nodes as MarkedToken[]).map((node, i): ReactNode => {
    switch (node.type) {
      case 'code': return <Code key={i} {...options} language={node.lang?.split(/\s/)[0].toLowerCase() ?? ''} text={node.text} />
      case 'heading': return createElement('h' + node.depth, { key: i }, nested(node.tokens))
      case 'blockquote': case 'strong': case 'em': case 'del': case 'paragraph':
        return createElement(node.type === 'paragraph' ? 'p' : node.type, { key: i }, nested(node.tokens))
      case 'list': return createElement(node.ordered ? 'ol' : 'ul', { key: i, start: node.start || undefined },
        node.items.map((item, index) => <li key={index}>{nested(item.tokens)}</li>))
      case 'checkbox': return <input key={i} type="checkbox" checked={node.checked} disabled />
      case 'table': {
        const cells = (row: { tokens: Token[] }[], tag: 'td' | 'th') => row.map((cell, j) =>
          createElement(tag, { key: j, style: { textAlign: node.align[j] } }, nested(cell.tokens)))
        return <div className="du-scroll" key={i}><table><thead><tr>{cells(node.header, 'th')}</tr></thead>
          <tbody>{node.rows.map((row: { tokens: Token[] }[], j: number) =>
            <tr key={j}>{cells(row, 'td')}</tr>)}</tbody></table></div>
      }
      case 'codespan': return <code key={i}>{node.text}</code>
      case 'link': {
        const body = nested(node.tokens)
        if (/^https?:\/\//i.test(node.href)) return <a key={i} href={node.href} target="_blank" rel="noreferrer"
          onClick={options.onLink ? e => { e.preventDefault(); options.onLink!(node.href) } : undefined}>{body}</a>
        return options.onLink && !/^[a-z][\w+.-]*:/i.test(node.href)
          ? <button key={i} onClick={() => options.onLink!(node.href)}>{body}</button> : body
      }
      case 'br': return <br key={i} />
      case 'hr': return <hr key={i} />
      case 'def': case 'space': return null
      case 'text': return node.tokens ? nested(node.tokens) : node.text
      case 'image': case 'html': case 'escape': case 'list_item': return node.text
    }
  })
}

// Keep fenced blocks whole. Only tokenize visible pages of large logs and prose.
function pages(text: string) {
  const lines = text.split('\n')
  if (lines.length <= 400) return [text]
  const result: string[] = []
  let fence = '', from = 0
  for (let i = 0; i < lines.length; i++) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(lines[i])?.[1]
    if (!fence && marker) fence = marker
    else if (fence && marker?.startsWith(fence) && lines[i].trim() === marker) fence = ''
    if (!fence && i - from >= 60) {
      result.push(lines.slice(from, i + 1).join('\n'))
      from = i + 1
    }
  }
  if (from < lines.length) result.push(lines.slice(from).join('\n'))
  return result
}

const Page = memo(function Page({ text, ...options }: Options & { text: string }) {
  return <div className="du-md">{tokens(marked.lexer(text, { gfm: true, breaks: true }), options)}</div>
})

export default memo(function Markdown({ text, ...options }: Options & { text: string }) {
  const chunks = useMemo(() => pages(text), [text])
  if (chunks.length === 1) return <Page text={text} {...options} />
  return <VirtualList count={chunks.length} itemKey={String} render={i => <Page text={chunks[i]} {...options} />} />
})
