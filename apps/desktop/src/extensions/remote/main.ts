import type { MainExtension } from '../../main/extensions'
import { manifest } from './manifest'

export default { manifest, async start(context){return (await import('./runtime')).startRemote(context)}, initial:settings => !!settings.remoteControl?.enabled } satisfies MainExtension
