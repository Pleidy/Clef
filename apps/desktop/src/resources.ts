import { PROTOCOL_VERSION } from '@clef/contracts'
import { engineLabel, engineSocket, scheme } from '@clef/product'
export * from '@clef/product'
export const protocolVersion = PROTOCOL_VERSION
export const launchAgentLabel = engineLabel(protocolVersion)
export const socketName = engineSocket(protocolVersion)
export { keychainServices } from '@clef/keychain'

export function isDeepLink(url: string) {
  return url.startsWith(`${scheme}://`)
}
