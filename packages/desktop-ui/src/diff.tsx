import { useMemo, useState } from 'react'
import { Columns2, FileDiff, Rows2 } from 'lucide-react'
import type { TurnChanges } from '@clef/contracts'
import { Lines } from './lines.tsx'
import { patchRows, type Edit } from './patch.ts'
import { labels, Surface, type Appearance } from './ui.tsx'
import './diff.css'

export { patchRows, type Edit } from './patch.ts'
export { VirtualList } from './virtual.tsx'

export interface DiffProps extends Appearance {
  patch: string
  files: TurnChanges['files']
  onComment?: (path: string, line: number, side: 'before' | 'after') => void
}

export default function DiffViewer({ patch, files, onComment, ...appearance }: DiffProps) {
  const t = labels(appearance.locale)
  const patches = useMemo(() => patch.split(/^(?=diff --git )/m), [patch])
  const [selected, select] = useState(0)
  const [split, setSplit] = useState(true)
  const index = Math.min(selected, patches.length - 1)
  const file = files[index]
  const { rows, added, removed } = useMemo(() => patchRows(patches[index], split), [patches, index, split])
  const path = file?.path ?? t('差异', 'Diff')

  function cell(edit?: Edit, side?: 'before' | 'after') {
    if (!edit) return <div className="du-blank" />
    const number = (which: 'before' | 'after') => {
      const value = edit[which]
      const className = value != null && value >= 10000 ? 'du-ln du-wide' : 'du-ln'
      return onComment && value != null ?
        <button className={className} title={t('批注', 'Comment')} onClick={() => onComment(path, value, which)}>{value}</button>
        : <span className={className}>{value}</span>
    }
    return <div className={'du-row du-cell ' + edit.type}>
      {side !== 'after' && number('before')}{side !== 'before' && number('after')}
      <span className="du-sign">{edit.type === 'add' ? '+' : edit.type === 'remove' ? '−' : ' '}</span>{edit.text}
    </div>
  }
  return <Surface {...appearance} className="du-diff">
    <header className="du-heading">
      <FileDiff />
      {files.length > 1 ? <select className="du-fill" aria-label={t('文件', 'File')} value={index} onChange={e => select(Number(e.target.value))}>
        {files.map((f, i) => <option key={f.path} value={i}>{f.path}</option>)}
      </select> : <span className="du-fill du-cut" title={path}>{file?.from && file.from + ' → '}{path}</span>}
      {file?.additions !== null && <><b>+{added}</b><b className="du-danger">−{removed}</b></>}
      <div className="du-choice">
        <button aria-pressed={split} onClick={() => setSplit(true)}><Columns2 />{t('分栏', 'Split')}</button>
        <button aria-pressed={!split} onClick={() => setSplit(false)}><Rows2 />{t('合并', 'Unified')}</button>
      </div>
    </header>
    <Lines key={path + split} count={rows.length} height={24} limit={22} label={path} render={i => {
      const row = rows[i]
      if ('note' in row) return <div className="du-hunk">{row.note}</div>
      return split ? <div className="du-pair">{cell(row.left, 'before')}{cell(row.right, 'after')}</div> : cell(row.left ?? row.right)
    }} />
  </Surface>
}
export { default as Highlight } from './highlight.tsx'
