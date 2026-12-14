import { settings } from '../provider-env/settings.ts'
import { keychainServices, macKeychain, MissingKey } from '@clef/keychain'
import type { ProviderKeys } from '@clef/providers'

export function providerKeys(directory: string, chain = macKeychain()): ProviderKeys {
  return {
    reference(routeId) {
      const ref = settings(directory).providerKeys?.[routeId]
      if (!ref) return
      if (ref.service !== keychainServices.provider) throw new MissingKey()
      return ref.account
    },
    resolveSecret: account => chain.get({ service: keychainServices.provider, account }),
  }
}
