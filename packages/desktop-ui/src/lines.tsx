import { useState, type ReactNode } from 'react'

// All visible rows share the same horizontal scroll offset, including both sides of a patch.
export function Lines({ count, render, limit = 18, height = 23, label }: {
  count: number
  render: (index: number) => ReactNode
  limit?: number
  height?: number
  label: string
}) {
  const [offset, setOffset] = useState(0)
  const start = Math.max(0, Math.min(count - limit, Math.floor(offset / height)) - 6)
  const end = Math.min(count, start + limit + 12)
  return <div role="region" aria-label={label} tabIndex={0} className="du-scroll du-lines"
    onScroll={e => setOffset(e.currentTarget.scrollTop)}
    style={{ maxHeight: limit * height, font: '12px/' + height + 'px var(--mono)', whiteSpace: 'pre' }}>
    <div style={{ minWidth: '100%', width: 'max-content', height: count * height, paddingTop: start * height }}>
      {Array.from({ length: end - start }, (_, i) => <div key={start + i} style={{ height }}>{render(start + i)}</div>)}
    </div>
  </div>
}
