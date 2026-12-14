const { appendFileSync, existsSync, readFileSync, watch, writeFileSync } = require('node:fs')
const { execFileSync } = require('node:child_process')
const { join } = require('node:path')
const { createInterface } = require('node:readline')

const root = process.argv[2]
const tape = JSON.parse(readFileSync(join(__dirname, '../../../packages/providers/test/fixtures/codex.json')))
const writer = execFileSync('/bin/ps', ['-p', String(process.ppid), '-o', 'ppid=']).toString().trim()
appendFileSync(join(root, 'pids'), process.pid + ' ' + process.ppid + ' ' + writer + ' ')
function replay(frames) {
  for (const frame of frames) console.log(JSON.stringify(frame))
}

function signal(name) {
  return new Promise(resolve => {
    const listener = watch(root, check)
    function check() {
      if (!existsSync(join(root, name))) return
      listener.close()
      resolve()
    }
    check()
  })
}

createInterface({ input: process.stdin }).on('line', async line => {
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') replay(tape.init)
  if (msg.method === 'thread/start') replay(tape.reply.slice(0, 2))
  if (msg.method === 'turn/start') {
    const scenario = msg.params.input[0].text
    const frames = tape[scenario]
    if (scenario === 'stream') {
      replay(frames.slice(2, 4))
      await signal('subscribed')
      replay(frames.slice(4, 5))
      await signal('rendered')
      replay(frames.slice(5))
    } else if (scenario === 'approval') replay(frames.slice(2, 5))
    else replay(frames.slice(2))
  }
  if (msg.id === 0 && msg.result.decision === 'accept') {
    writeFileSync('report.txt', execFileSync('/usr/bin/printf', ['APPROVAL']))
    replay(tape.approval.slice(5))
  }
})
