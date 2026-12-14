import {
  _unstable_crypto_kdf_hkdf_sha256_extract as extract,
  _unstable_crypto_kdf_hkdf_sha256_expand as expand,
} from 'react-native-libsodium'
import { strToU8 } from 'fflate'
import { b64, bytes } from './crypto'
import { nativeRemote } from '../modules/clef-remote'
import type { Computer } from './transport'

export async function connectRemote(computer: Computer) {
  if (!computer.remoteEnabled || !computer.remotePort) throw Error('请先在电脑端授权')
  const key = bytes(computer.key, 32)
  let prk: Uint8Array | undefined, auth: Uint8Array | undefined
  try {
    prk = extract(key, strToU8(computer.host))
    auth = expand(prk, 'com.clef.remote.v1/device-key/' + computer.deviceId, 32)
    const credential = computer.credential
    const relay =
      credential &&
      computer.relay &&
      /^wss:\/\//i.test(computer.relay) &&
      credential.deviceId === computer.deviceId
        ? JSON.stringify({ config: { address: computer.relay, roomId: credential.roomId }, credential })
        : ''
    const candidates = [...(computer.remoteCandidates ?? [])]
    if (!candidates.length) {
      for (const url of [computer.address, computer.alternate]) {
        const address = /^ws:\/\/([\d.]+):/.exec(url ?? '')?.[1]
        if (address) candidates.push({ kind: address.startsWith('100.') ? 'overlay' : 'lan', address })
      }
    }
    return nativeRemote().connect(
      computer.host,
      computer.deviceId,
      b64(auth),
      computer.remotePort,
      candidates.sort((a, b) => Number(a.kind === 'overlay') - Number(b.kind === 'overlay')).map((c) => c.address),
      relay,
    )
  } finally {
    key.fill(0)
    prk?.fill(0)
    auth?.fill(0)
  }
}
