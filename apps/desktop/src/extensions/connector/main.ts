import { join } from 'node:path'
import { connectUnix, type Json } from '@clef/wire'
import type { MainExtension } from '../main'
import { manifest } from './manifest'

export default {
  manifest, engine: true, initial: () => false,
  start({ directory }) {
    return {
      async command(value) {
        const result = Promise.withResolvers<Json>()
        const link = await connectUnix(join(directory, 'com.clef.connector.v1.sock'), {
          onMessage(data) { result.resolve(data) },
        })
        void link.closed.then(() => result.reject(Error('Connector disconnected')))
        link.send(value as Json)
        return result.promise.finally(() => link.close())
      },
      async stop() {},
    }
  },
} satisfies MainExtension
