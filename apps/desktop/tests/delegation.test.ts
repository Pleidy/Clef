import { expect, test } from 'vitest'
import type { TaskRoute } from '../src/ports'
import { delegation, resolveDelegation } from '../src/renderer/delegation'

test('delegation must be an explicit instruction in the user message', () => {
  for (const s of ['@ocgo','调用@ocgo 子会话是什么意思？','请不要调用@ocgo 子会话','示例 调用@ocgo 子会话问hi','调用@ocgo 子会话问hi\n日志','分析这个项目', '直接处理', '不要派发', '@Claude', '解释「派发」一词', '“派发 Claude 子会话检查测试”', '日志：派发子会话', '派发两个子会话\n日志', '派发子会话是什么意思？']) expect(delegation(s)).toBeUndefined()
  expect(delegation('调用@ocgo 子会话问hi')).toEqual({ count: 1, provider: 'ocgo', jobs: ['问hi'] })
  expect(delegation('派发 Claude 子会话检查测试')).toEqual({ count: 1, provider: 'Claude', jobs: ['检查测试'] })
  expect(delegation('派发两个子会话分别处理界面和测试')).toEqual({ count: 2, provider: '', jobs: ['界面', '测试'] })
})

const ocgo: TaskRoute = {
  id: '00000000-0000-4000-8000-000000000001', name: 'ocgo',
  route: { kind: 'proxy', protocol: 'openai-responses', driver: 'codex', transport: 'app-server' },
  presets: [
    { id: 'default', alias: '默认' },
    { id: 'orchestrate', alias: '编排', serviceId: 'two', model: 'shared' },
    { id: 'review', alias: '编排复核' },
    { id: 'short', alias: '63A' },
  ],
}

test('a saved shortcut can be adjacent to both the command and task', () => {
  for (const text of ['编排完成处理', ' 编排 完成处理', '编排：完成处理', '「编排」完成处理', '「orchestrate」完成处理']) {
    expect(resolveDelegation('派发ocgo 子会话' + text, [ocgo])).toMatchObject({
      route: { id: ocgo.id }, preset: { id: 'orchestrate', serviceId: 'two' }, jobs: ['完成处理'],
    })
  }
  expect(resolveDelegation('派发ocgo 子会话编排复核数据', [ocgo])).toMatchObject({ preset: { id: 'review' }, jobs: ['数据'] })
  expect(resolveDelegation('派发ocgo 子会话编排', [ocgo])?.jobs).toEqual([''])
  expect(resolveDelegation('派发子会话 63a 完成处理', [ocgo], ocgo.id)).toMatchObject({ preset: { id: 'short' }, jobs: ['完成处理'] })
})

test('shortcuts are scoped to one provider and do not rewrite ordinary text or batches', () => {
  const other = { ...ocgo, id: 'other', name: 'other', presets: ocgo.presets.slice(0, 1) }
  for (const task of ['检查编排流程', '63ABC', '未保存 任务']) {
    expect(resolveDelegation('派发ocgo 子会话' + task, [ocgo])).toMatchObject({ preset: { id: 'default' }, jobs: [task] })
  }
  expect(resolveDelegation('派发other 子会话编排完成处理', [ocgo, other])).toMatchObject({
    preset: { id: 'default' }, jobs: ['编排完成处理'], profile: undefined,
  })
  expect(resolveDelegation('派发other 子会话「编排」完成处理', [ocgo, other])).toMatchObject({ profile: '编排', preset: undefined })
  expect(resolveDelegation('派发两个子会话分别处理编排验收和测试', [ocgo], ocgo.id)?.jobs).toEqual(['编排验收', '测试'])
  expect(resolveDelegation('派发ocgo 子会话编排完成处理？', [ocgo])).toBeUndefined()
})
