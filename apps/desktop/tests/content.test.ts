import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { Request } from '../src/renderer/request'

it('renders command, file and MCP parameters before collapsed JSON', () => {
  for (const [tool, input, title, value] of [
    ['commandExecution', { command: 'echo hello', cwd: '/workspace' }, '允许执行这条命令吗？', 'echo hello'],
    ['fileChange', { grantRoot: 'src/app.ts' }, '允许修改这个文件吗？', 'src/app.ts'],
    ['read_url_content', { rawInput: { Url: 'https://relay.example.com/samples/tokyo.json' } }, '允许访问这个网络地址吗？', 'relay.example.com'],
    ['list_notes', { query: 'release' }, 'MCP 工具调用', 'release']
  ] as const) {
    const text = JSON.stringify({ tool, input })
    const html = renderToStaticMarkup(createElement(Request, { prompt: { kind: 'approval', text, sessionApproval: false }, impact: text }))
    const [body, raw] = html.split('<details>')
    expect(body).toContain(title)
    expect(body).toContain(value)
    expect(body).not.toContain('{')
    expect(raw).toContain('原始 JSON')
  }
})

it('shows question text and keeps structured option details collapsed', () => {
  const html = renderToStaticMarkup(createElement(Request, {
    prompt: { kind: 'question', text: '选择目标', options: ['主分支'] },
    impact: JSON.stringify([{ id: 'branch', question: '选择目标', options: [{ label: '主分支' }] }])
  }))
  expect(html.split('<details>')[0]).toContain('选择目标')
  expect(html.split('<details>')[1]).toContain('branch')
})
