// Enable the V8 logpoint only after measuring idle and memory. No inspector port.
import { readFileSync } from 'node:fs'

if (process.argv[2] === '--writer') process.stdin.once('data', async () => {
  const { Session } = await import('node:inspector/promises')
  const url = new URL('./index.js', import.meta.url)
  const lines = readFileSync(url, 'utf8').split('\n')
  const lineNumber = lines.findIndex(line => line.includes('return { ...stream, [key]: { ...update, text } }'))
  if (lineNumber < 0) throw new Error('Update the mergeStream logpoint for the new engine build')
  const session = new Session()
  session.connect()
  await session.post('Debugger.enable')
  globalThis.perfMerged = text => {
    const engine = Number(process.hrtime.bigint()) / 1e6
    console.log(JSON.stringify({ seq: Number(text.slice(6)), engine, text }))
    return false
  }
  const { locations } = await session.post('Debugger.setBreakpointByUrl', {
    url: url.href, lineNumber,
    condition: 'update.text.startsWith("trace:") && globalThis.perfMerged(update.text)',
  })
  if (!locations.length) throw new Error('No matching mergeStream location')
  console.log('{"type":"tracing"}')
})
