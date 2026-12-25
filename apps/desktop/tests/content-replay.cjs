const { appendFileSync, readFileSync, writeFileSync } = require('node:fs')
const { execFileSync } = require('node:child_process')
const { join } = require('node:path')
const { createInterface } = require('node:readline')
const { setTimeout: wait } = require('node:timers/promises')

const root = process.argv[2]
const recordings = process.argv[3] && JSON.parse(readFileSync(process.argv[3], 'utf8'))
const load = file => JSON.parse(readFileSync(join(__dirname, '../../..', file), 'utf8'))
const tape = load('packages/providers/test/fixtures/codex.json')
const writer = execFileSync('/bin/ps', ['-p', String(process.ppid), '-o', 'ppid=']).toString().trim()
appendFileSync(join(root, 'pids'), process.pid + ' ' + process.ppid + ' ' + writer + ' ')
const send = value => console.log(JSON.stringify(value))
const record = value => appendFileSync(join(root, 'turns'), JSON.stringify(value) + '\n')
const item = value => send({ method: 'item/completed', params: { threadId: 's1', turnId: 't1', item: value } })
function rich() {
  const frames = name => load('packages/providers/test/fixtures/native-protocol/' + name + '.json').frames.map(x => x.frame)
  const commands = frames('codex-0.173-p3-my-relay')
  const images = frames('codex-0.173-p45-my-relay')
  const command = commands.find(x => x.method === 'item/completed' && x.params.item.type === 'commandExecution')
  const image = images.find(x => x.method === 'item/completed' && x.params.item.type === 'imageView')
  load('packages/providers/test/fixtures/native-protocol/turn-plans.json').codexAppServer.slice(1).forEach(send)
  send(command)
  for (const name of ['趋势.png', '分布.png']) {
    item({ ...image.params.item, id: name, path: join(process.cwd(), name) })
  }
  // Extra cases for the content E2E only.
  if (!recordings) {
    item({ type: 'commandExecution', id: 'lint', command: 'pnpm lint', status: 'failed', exitCode: 1,
      startedAtMs: 1200, completedAtMs: 2520 })
    item({ type: 'subAgentActivity', id: 'child-thread', agentThreadId:'native-1', agentPath:'/root/my-relay', kind:'completed' })
    item({ type: 'collabAgentToolCall', id: 'call_fixture', status: 'completed', tool: '核对图表标注', prompt: '已复核两份图表的标题和坐标轴。' })
    item({ type: 'reasoning', id: 'reason', summary: ['对照两组数据，检查坐标轴和空值。'] })
  }
  const text = '### 图表检查结果\n两张图已更新。运行 **检查** 前，先补齐缺失的标签。\n\n```ts\nconst series = [12, 16, 23]\n```'
  for (const delta of [text.slice(0, -10), text.slice(-10)]) send({ ...tape.stream[4], params: { ...tape.stream[4].params, delta } })
  item({ type: 'agentMessage', id: 'm1', text })
  writeFileSync('chart.ts', 'export const series = [12, 16, 23]\n')
}

createInterface({ input: process.stdin }).on('line', async line => {
  const { id, method, params, result } = JSON.parse(line)
  if (method === 'initialize') send({ ...tape.init[0], result: { commands: [{ name: 'status' }] } })
  if (method === 'thread/start' || method === 'thread/resume') send({ id, result: tape.reply[0].result })
  if (method === 'turn/start') {
    const prompt = params.input[0].text
    record({ prompt, model: params.model, effort: params.effort, mode: params.sandboxPolicy.type, cwd: process.cwd() })
    tape.reply.slice(2, 4).forEach(send)
    if (prompt.startsWith('汇总检查结果') || prompt === '等待中止') return
    const sample = recordings?.[prompt]
    if (sample) await wait(sample.durationMs)
    if (prompt === '创建回归文件') writeFileSync('acceptance.txt', 'OK')
    const chart = prompt === '核对项目图表'
    if (sample?.commands) {
      for (let i = 0; i < sample.commands; i++) item({ type: 'commandExecution', id: 'log-' + i, command: 'test ' + i,
        status: 'completed', exitCode: 0, aggregatedOutput: 'a'.repeat(1024) })
      item({ type: 'agentMessage', id: 'reply', text: '回放完成 ' + prompt })
    } else if (chart) rich()
    else tape.reply.slice(4, 6).forEach(send)
    const [usage, end] = (chart ? tape.stream : tape.reply).slice(6)
    send(sample ? { ...usage, params: { ...usage.params, tokenUsage: sample.tokenUsage } } : usage)
    send(end)
  }
  if (method === 'turn/steer') {
    record({ steer: params.input[0].text })
    send({ id, result: { turnId: 't1' } })
    send(tape.approval[4])
  }
  if (id === 0 && result?.decision === 'decline') {
    record({declined:true})
    send(tape.approval[5])
  }
  if (id === 0 && result?.decision === 'accept') tape.approval.slice(5).forEach(send)
})
