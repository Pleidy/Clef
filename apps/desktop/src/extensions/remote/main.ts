import type { MainExtension } from '../../main/extensions'
import { manifest } from './manifest'

export default { manifest, initial:settings => !!settings.remoteControl?.enabled } satisfies MainExtension
