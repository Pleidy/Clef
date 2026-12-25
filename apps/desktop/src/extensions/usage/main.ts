import type { MainExtension } from '../../main/extensions'
import { manifest } from './manifest'

export default { manifest, initial:() => true } satisfies MainExtension
