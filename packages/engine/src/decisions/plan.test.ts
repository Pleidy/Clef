import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { claude } from '@clef/providers'
import { providerRequest, responseFrame } from './provider.ts'

it('preserves the plan and returns approval or feedback through the recorded Claude control envelope', () => {
  const fixture = new URL('../../../providers/test/fixtures/native-protocol/claude-2.1.330.json', import.meta.url)
  const { frames } = JSON.parse(readFileSync(fixture,'utf8'))
  const { frame } = frames.find(({frame}: {frame:{ request?: { tool_name?:string } }}) => frame.request?.tool_name === 'Bash')
  const parse = claude.createParser({attemptId:'a',turnId:'t'})
  const plan = '## 搜索\n1. 调整排序\n2. 验证'
  frame.request.tool_name = 'ExitPlanMode'
  frame.request.input = {plan}
  const [event] = parse(frame)
  if (event.type !== 'decision.requested') throw Error(event.type)
  const request = providerRequest(event,'host','turn')
  expect(JSON.parse(request.prompt)).toEqual({tool:'ExitPlanMode',input:{plan}})
  expect(responseFrame(false,request,{kind:'approve',scope:'once'})).toMatchObject({
    response:{ request_id:frame.request_id,response:{behavior:'allow',updatedInput:{plan}} } })
  expect(responseFrame(false,request,{kind:'reject',reason:'补充测试'})).toMatchObject({
    response:{response:{behavior:'deny',message:'补充测试'}} })
})
