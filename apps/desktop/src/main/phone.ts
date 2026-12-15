import { hostname, networkInterfaces } from 'node:os'
import { nearby, PhoneNotice, type PhoneAdmin, type ListPatch, type LocalCatalog } from '@clef/contracts'
import { connectUnix, desktopSocketPath, versions, type WireSession } from '@clef/wire'
import { clipboard } from 'electron'
import type { PairState } from '../ports'

export function phoneAddresses() {
  return Object.entries(networkInterfaces()).flatMap(([name, entries]) =>
    (entries ?? []).flatMap(ip => {
      const kind = ip.family === 'IPv4' && !ip.internal && nearby(ip.address)
      return kind ? [{ name, kind, address: ip.address }] : []
    }))
}

export function phonePairing(directory: string, publish: (event: PairState) => void) {
  let pending: WireSession | undefined
  let check: Extract<PhoneNotice, { type: 'phone.check' }> | undefined
  let expiry: ReturnType<typeof setTimeout> | undefined
  function cancel() {
    clearTimeout(expiry)
    check = undefined
    pending?.close()
    pending = undefined
  }
  async function open(action: PhoneAdmin['action'], receive: (notice: PhoneNotice) => void) {
    const link = await connectUnix(desktopSocketPath(directory), {
      onMessage(raw, source) {
        if (raw && typeof raw === 'object' && 'type' in raw && raw.type === 'welcome') {
          source.send({ type: 'phone.manage', action })
        } else receive(PhoneNotice.parse(raw))
      },
    })
    link.send({ type: 'hello', versions, client: 'desktop' })
    return link
  }
  async function status(action: PhoneAdmin['action'] = { kind: 'list' }) {
    const result = Promise.withResolvers<Extract<PhoneNotice, { type: 'phone.devices' }>>()
    const link = await open(action, notice => {
      if (notice.type === 'phone.devices') {
        result.resolve({ ...notice, devices: notice.devices.filter(d => d.status === 'active') })
      }
    })
    void link.closed.then(() => result.reject(new Error('引擎已断开')))
    return result.promise.finally(() => link.close())
  }
  async function manage(action?: PhoneAdmin['action']) {
    return (await status(action)).devices
  }
  return {
    manage, status,
    async remote(action: Extract<PhoneAdmin['action'], {kind:'remoteSecrets'|'remoteRelaySign'}>) {
      const result=Promise.withResolvers<PhoneNotice>()
      const link=await open(action,result.resolve)
      const timeout=setTimeout(()=>link.close(),5000)
      void link.closed.then(()=>result.reject(Error('引擎已断开')))
      return result.promise.finally(()=>{clearTimeout(timeout);link.close()})
    },
    async preferences(patch: ListPatch, seed: boolean) {
      const result = Promise.withResolvers<ListPatch>()
      const link = await open({ kind: 'preferences', patch, seed }, notice => {
        if (notice.type === 'phone.preferences') result.resolve(notice.value)
      })
      void link.closed.then(() => result.reject(Error('引擎已断开')))
      return result.promise.finally(() => link.close())
    },
    async devices(catalog?: LocalCatalog) {
      const devices = await manage(catalog && { ...catalog, kind: 'catalog' })
      return devices.map(d => d.deviceId)
    },
    async start(address = phoneAddresses()[0]?.address, copied = false) {
      cancel()
      if (!address) throw new Error('没有局域网地址')
      const { default: qrcode } = await import('qrcode-generator')
      const result = Promise.withResolvers<string>()
      const link = pending = await open({ kind: 'invite', address, name: hostname(), copied }, notice => {
        if (notice.type === 'phone.invite') {
          if (copied) {
            clipboard.writeText(notice.link)
            if (notice.link.startsWith('https://')) {
              clearTimeout(expiry)
              expiry = setTimeout(() => { cancel(); publish({ kind: 'expired' }) }, 120_000)
              return result.resolve('copied-web')
            }
            return result.resolve('')
          }
          const qr = qrcode(0, 'M')
          qr.addData(notice.link)
          qr.make()
          const entry = notice.link.startsWith('https://') ? 'web' : 'app'
          result.resolve(qr.createSvgTag({ scalable: true }).replace('<svg ', '<svg data-entry="' + entry + '" '))
        } else if (notice.type === 'phone.check') {
          if (copied) {
            clearTimeout(expiry)
            expiry = setTimeout(() => { cancel(); publish({ kind: 'expired' }) }, 120_000)
          }
          check = notice
          publish({ kind: 'verify', code: check.code, phoneId: check.deviceId })
        } else if (notice.type === 'phone.devices' && notice.listenError) {
          result.reject(new Error(notice.listenError.code))
          cancel()
        } else if (notice.type === 'phone.devices' && check && notice.devices.some(d => d.deviceId === check?.deviceId && d.status === 'active')) {
          publish({ kind: 'active', phoneId: check.deviceId })
          cancel()
        } else if (notice.type === 'phone.cancelled') {
          publish({ kind: 'expired' })
          cancel()
        }
      })
      void link.closed.then(() => {
        result.reject(new Error('配对已中断'))
        if (link === pending) { cancel(); publish({ kind: 'failed' }) }
      })
      expiry = setTimeout(() => { cancel(); publish({ kind: 'expired' }) }, copied ? 600_000 : 120_000)
      return result.promise
    },
    confirm(code: string) {
      if (!check || check.code !== code) throw new Error('核对码已失效')
      pending!.send({ type: 'phone.manage', action: { kind: 'allow', connectionId: check.connectionId, code } })
    },
    cancel, close: cancel,
  }
}
