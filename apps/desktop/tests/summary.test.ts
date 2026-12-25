import { expect, it } from 'vitest'
import { classify, summarize, tally, formatCounts, fitSummary, mobileOmission } from '@clef/product/process'

it('counts completed actions in display order and distinct paths within each file category', () => {
  const actions = [
    { command: 'pkill node' }, { category: 'background' }, { category: 'agent' },
    { category: 'edit', paths: ['a.ts', 'a.ts'] }, { category: 'edit', paths: ['a.ts'] },
    { category: 'read', paths: ['a.ts'] }, { category: 'read', paths: ['a.ts', 'lib/a.ts'] },
    { category: 'search' }, { category: 'internal' }, { category: 'thinking' }, { category: 'plan' },
    { command: 'npm publish' }, { command: 'git push' }, { command: 'rm build.js' },
    { command: 'cat a.ts' }, { command: 'rg test' }
  ].map(a => ({ ...a, status: 'success' }))
  const items = [...actions, { command: 'git push', status: 'failed' },
    { command: 'npm publish', status: 'waiting' }, { command: 'ls', status: 'running' }]
  expect(summarize(items).map(s => s.text)).toEqual([
    '已运行 3 个命令（1 个失败）', '已读取 2 个文件', '已搜索 1 次', '已编辑 1 个文件', '已启动 1 个子代理',
    '已完成 1 个后台命令', '已删除 1 项', '已推送 1 次', '已发布 1 次', '已停止 1 项'
  ])
  expect(summarize(items, true).map(s => s.text)).toEqual([
    'Ran 3 commands (1 failed)', 'Read 2 files', 'Searched once', 'Edited 1 file', 'Started 1 subagent',
    'Completed 1 background command', 'Deleted 1 item', 'Pushed once', 'Published once', 'Stopped 1 item'
  ])
})

it.each([
  ['cd build && /bin/rm -rf dist', 'delete'],
  ['git -C work push origin main', 'push'],
  ["ssh -o BatchMode=yes server 'cd app && npm publish'", 'publish'],
  ['bash -lc "cd app && pkill node"', 'stop'],
  ["cat <<'END'\ngit push\nEND\nrm build.js", 'delete'],
])('uses the executed program in %s and counts an unsuccessful attempt as a command', (command, category) => {
  expect(classify({command, status:'success'})).toBe(category)
  expect(summarize([{command, status:'failed'}])).toEqual([{category:'command', text:'已运行 1 个命令（1 个失败）'}])
})

it.each([
  'echo "ready; rm -rf build && git push"', "printf '%s' 'pkill node'", 'git commit -m "npm publish"',
  "cat <<'END'\nrm -rf build\nEND", 'ls # note: git push && pkill node',
  'npm publish --dry-run', 'git push origin main --dry-run', 'kill -0 123',
  "ssh server 'echo git push'", "bash -c 'echo rm build'"
])('ignores non-executing mentions in %s', command => {
  expect(classify({command})).toBe('command')
})

it.each([
  'rm -f /tmp/a /private/tmp/b /var/folders/ab/c/T/d',
  'unlink "$TMPDIR/cache"',
  'scratch=$(mktemp -d) && rm -rf "$scratch"',
  'scratch=/private/tmp/build; rm -f "${scratch}/index.html"',
  'x="$TMPDIR/work"; rmdir "$x"',
  'find /tmp/build -type f -delete'
])('treats only temporary targets as ordinary cleanup in %s',command=>{
  expect(classify({command})).toBe('command')
})

it.each([
  'rm /tmp/log build.js', 'rm "$unknown"', 'rm /tmp-old/file', 'rm /tmp/../project/file',
  'scratch=$(mktemp -d); rm -rf "$scratch" "$project"', 'dir=dist; rm -rf "$dir"'
])('keeps a deletion when a target is real or unknown in %s',command=>{
  expect(classify({command})).toBe('delete')
})

it('formats a transferred tally exactly like the desktop summary and omits by platform', () => {
  const actions = [
    { command: 'test', status: 'failed' },
    { category: 'read', paths: ['a.ts', 'a.ts'], status: 'done' },
    { category: 'search', status: 'done' },
    { category: 'background', status: 'done' },
    { command: 'rm build', status: 'success' },
    { command: 'git push', status: 'success' }
  ]
  const items = formatCounts(tally(actions))
  expect(items).toEqual(summarize(actions))
  const desktop = { order: ['background','search','read','command','edit','agent'], ellipsis: true } as const
  expect(fitSummary(items, desktop, text => !text.includes('后台'))).toBe(
    '已运行 1 个命令（1 个失败），已读取 1 个文件，已搜索 1 次，已删除 1 项，已推送 1 次…')
  expect(fitSummary(items, mobileOmission, text => !text.includes('失败'))).toBe(
    '已运行 1 个命令，已读取 1 个文件，已搜索 1 次，已完成 1 个后台命令，已删除 1 项，已推送 1 次')
  expect(fitSummary(items, mobileOmission, text => !text.includes('读取'))).toBe(
    '已运行 1 个命令，已搜索 1 次，已完成 1 个后台命令，已删除 1 项，已推送 1 次')
  expect(fitSummary(items, mobileOmission, () => false)).toBe('已删除 1 项，已推送 1 次')
  expect(fitSummary(formatCounts(tally(actions), true), mobileOmission, text => !text.includes('failed'), true))
    .toBe('Ran 1 command, Read 1 file, Searched once, Completed 1 background command, Deleted 1 item, Pushed once')
})
