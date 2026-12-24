// One horizontal snap point per page. A second row needs room for two usable timelines.
export function liveCapacity(width: number, height: number) {
  const columns = Math.max(1, Math.min(4, Math.floor(width / 280)))
  return { columns, capacity: columns > 1 && height >= 600 ? columns * 2 : columns }
}

export function liveGrid(count: number, maxColumns: number) {
  // With a single row, share all available width, including on the last page.
  const columns = Math.min(count, maxColumns)
  if (count <= columns) return { columns, rows: 1, tall: 0, span: 1 }
  // Five panes have a double-width lead pane. Six and seven have two and one tall panes.
  if (count === 5 && columns === 4) return { columns, rows: 2, tall: 1, span: 2 }
  return { columns, rows: 2, tall: 2 * columns - count, span: 1 }
}

export function liveText(columns: number, width: number) {
  return columns <= 3 ? 15 - columns : width >= 360 ? 11 : 10.5
}
