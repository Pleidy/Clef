// Observer entry for the staged host in the latency scenario. The host bundle is unchanged.
import { tracingChannel } from 'node:diagnostics_channel'
import { createInterface } from 'node:readline'

tracingChannel('child_process.spawn').subscribe({
  end({ process: child }) {
    child.once('spawn', () => {
      createInterface({ input: child.stdout }).on('line', line => {
        const host = Number(process.hrtime.bigint()) / 1e6
        const match = line.match(/"delta":"trace:(\d+)/)
        if (match) console.log(JSON.stringify({ seq: Number(match[1]), host }))
      })
    })
  },
})
await import('./dist/clef-host.js')
