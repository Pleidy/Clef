#!/usr/bin/env node
import { startHost } from './index.ts'

const host = await startHost(process.argv[2]!)
const ready = { type: 'listening', path: host.path }
if (process.send) {
  process.send(ready)
  process.once('message', message => {
    if (message === 'close') void host.close()
  })
  await host.closed
  if (process.connected) process.disconnect()
} else {
  process.stdout.write(JSON.stringify(ready) + '\n')
}
