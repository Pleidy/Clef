import type { TerminalTab } from '@clef/contracts'

export function terminalLabels(tabs: TerminalTab[], titles: Record<string, string>) {
  const labels = tabs.map(tab => {
    const title = titles[tab.id]?.replace(/\p{Cc}/gu, '').trim()
    const name = title && !tab.exit ? title : tab.shell
    const cwd = tab.cwd.replace(/\/$/, '')
    const directory = /^\/Users\/[^/]+$/.test(cwd) ? '~' : cwd.split('/').at(-1) || '/'
    return { name, directory, number: undefined as number | undefined }
  })
  const groups = Map.groupBy(labels, label => label.name + '\0' + label.directory)
  for (const group of groups.values()) {
    if (group.length > 1) group.forEach((label, i) => { label.number = i + 1 })
  }
  return labels
}
