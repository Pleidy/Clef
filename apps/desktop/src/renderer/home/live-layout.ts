export function liveCapacity(width: number, _height: number) {
  const columns = Math.max(1, Math.min(4, Math.floor(width / 280)))
  return { columns, capacity: columns }
}

export function liveGrid(count: number, maxColumns: number) {
  return { columns: Math.min(count, maxColumns), rows: 1, tall: 0, span: 1 }
}

export function liveText(columns: number, width: number) {
  return columns <= 3 ? 15 - columns : width >= 360 ? 11 : 10.5
}
