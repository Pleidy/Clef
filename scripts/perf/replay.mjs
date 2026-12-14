#!/usr/bin/env node
// Only "node" and this executable are on clefd's PATH.
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'
import tape from '../../packages/providers/test/fixtures/codex.json' with { type: 'json' }

import synthetic from '../../packages/providers/test/fixtures/codex.synthetic.json' with { type: 'json' }

export const replyText = tape.reply.find(frame => frame.method === 'item/completed').params.item.text
const started = tape.reply.findIndex(frame => frame.method === 'turn/started')
const send = frame => process.stdout.write(JSON.stringify(frame) + '\n')
const delta = tape.stream.find(frame => frame.method === 'item/agentMessage/delta')
const write = text => send({ ...delta, params: { ...delta.params, delta: text } })

// One line per tick. Scheduling against the origin avoids accumulating timer drift.
function stream(control, count) {
  const start = performance.now()
  let i = 0
  function tick() {
    write(count ? `trace:${i}\n` : line(i))
    if (++i === 1) control.write('streaming\n')
    if (i !== count) timer = setTimeout(tick, start + i * 1000 / 60 - performance.now())
  }
  tick()
}

export function line(i) {
  return `${String(i).padStart(6, '0')} ${replyText} synthetic output!\n`
}

let timer
if (import.meta.main) {
  for await (const raw of createInterface({ input: process.stdin })) {
    const { method, id, params } = JSON.parse(raw)
    if (method === 'initialize') send({ id, result: {} })
    if (method === 'thread/start') tape.reply.slice(0, 2).forEach(send)
    if (method !== 'turn/start') continue
    tape.reply.slice(2, started + 1).forEach(send)
    const control = createConnection('replay.sock')
    control.write(JSON.stringify({ pid: process.pid, host: process.ppid, id: params.input[0].text }) + '\n')
    control.on('close', () => process.exit())
    const commands = createInterface({ input: control })
    commands.on('line', command => {
      if (command === 'complete') tape.reply.slice(started + 1).forEach(send)
      if (command.startsWith('stream')) stream(control, Number(command.split(' ')[1]))
      if (command === 'history') {
        clearTimeout(timer)
        write(Array.from({ length: 100_000 }, (_, i) => line(i)).join(''))
        // A subsequent synthetic question is observable through the real inbox.
        send(synthetic.question[0])
      }
    })
  }
}
