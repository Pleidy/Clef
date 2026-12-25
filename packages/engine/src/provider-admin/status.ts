import { randomUUID } from 'node:crypto'
import { localFrame } from '@clef/contracts'
import { statusText } from '@clef/integrations'
import { connectUnix, localHost, localSocketPath, localVersions as versions } from '@clef/wire'

const directory = process.argv[2]
const link = await connectUnix(localSocketPath(directory), {
  onMessage(data) {
    const frame = localFrame(data)
    if (!frame) return
    if (frame.type === 'welcome') {
      link.send({ type: 'command', operationId: randomUUID(), body: { kind: 'subscribe', subscriptionId: 'status',
        cursor: { host: localHost, stream: 'counts', generation: 0, seq: 0 } } })
    }
    if (frame.type === 'event' && frame.projection.item.kind === 'counts') {
      console.log(statusText(frame.projection.item.value, process.env.CLEF_PARENT_ATTEMPT))
      link.close()
    }
  },
})
link.send({ type: 'hello', client: 'cli', versions })
await link.closed
