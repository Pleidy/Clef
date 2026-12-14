export interface Edit {
  type: 'add' | 'remove' | 'context'
  before?: number
  after?: number
  text: string
}
type Row = { note: string } | { left?: Edit; right?: Edit }

export function patchRows(patch: string, split: boolean) {
  const rows: Row[] = []
  let before = 0, after = 0, added = 0, removed = 0, inHunk = false
  let deletion = 0
  for (const line of patch.split(/\r?\n/)) {
    if (!line) continue
    if (line.startsWith('@@')) {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line)
      if (hunk) {
        inHunk = true
        before = Number(hunk[1])
        after = Number(hunk[2])
      }
    }
    if (!inHunk || !' +-'.includes(line[0])) {
      if (!/^(diff --git |index |--- |\+\+\+ )/.test(line)) rows.push({ note: line })
      deletion = rows.length
      continue
    }
    const text = line.slice(1)
    if (line[0] === '-') {
      rows.push({ left: { text, type: 'remove', before: before++ } })
      removed++
    } else if (line[0] === '+') {
      const right: Edit = { text, type: 'add', after: after++ }
      const pair = rows[deletion]
      if (split && pair && 'left' in pair && !pair.right) pair.right = right
      else rows.push({ right })
      deletion++
      added++
    } else {
      const both: Edit = { text, type: 'context', before: before++, after: after++ }
      rows.push({ left: both, right: both })
      deletion = rows.length
    }
  }
  return { rows, added, removed }
}
