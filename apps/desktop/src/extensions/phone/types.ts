import type { PhoneNotice, RelayStatus } from '@clef/contracts'
import type { KeyRef } from '../../ports'
declare module '../../ports' {
  interface Settings {
    phonePort?: number
    pairedPhones?: string[]
    relay?: RelaySettings
  }
}
export interface RelaySettings {
  address: string
  passwordRef: KeyRef
}

export type ProbeResult =
  | { status: 'connected'; path: 'relay'; latencyMs: number }
  | { status: 'unavailable'; reason?: RelayStatus['reason'] }

export type PairState = { kind: 'verify'; code: string; phoneId: string } | { kind: 'active'; phoneId: string }
  | { kind: 'expired' } | { kind: 'failed' }

export type PhoneSettings = Extract<PhoneNotice, { type: 'phone.devices' }> & {
  addresses: { name: string; kind: 'lan' | 'overlay'; address: string }[]
}
