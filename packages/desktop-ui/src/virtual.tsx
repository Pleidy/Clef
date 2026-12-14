import { useRef, type ReactNode } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'

export function VirtualList({ count, render, itemKey }: {
  count: number
  render: (index: number) => ReactNode
  itemKey: (index: number) => string
}) {
  const viewport = useRef<HTMLDivElement>(null)
  const rows = useVirtualizer({
    count, getItemKey: itemKey, getScrollElement: () => viewport.current,
    estimateSize: () => 76, overscan: 4,
  })
  return <div className="du-scroll" ref={viewport} style={{ maxHeight: 'min(70vh, 680px)' }}>
    <div style={{ height: rows.getTotalSize(), position: 'relative' }}>
      {rows.getVirtualItems().map(row =>
        <div key={row.key} data-index={row.index} ref={rows.measureElement}
          style={{ position: 'absolute', top: 0, width: '100%', transform: 'translateY(' + row.start + 'px)' }}>
          {render(row.index)}
        </div>)}
    </div>
  </div>
}
