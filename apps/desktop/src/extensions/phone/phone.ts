import { hostname, networkInterfaces } from 'node:os'
import { Driver, nearby, PhoneNotice, type PhoneAdmin, type LocalCatalog, type ProjectList } from '@clef/contracts'
import { openManagement } from '../../main/desktop-management'
import { type WireSession } from '@clef/wire'
import { clipboard } from 'electron'
import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import { hasGeminiRoute } from '../../resources'
import type { Settings } from '../../ports'
import type { PairState } from './types'

function routes(settings: Settings) {
  return [...Driver.options.filter(id => id !== 'gemini' || !hasGeminiRoute(settings.customProviders)).map(id => ({ id, ...settings.providers?.[id] })), ...settings.customProviders ?? []]
}

export function phoneCatalog(settings: Settings, projects: ProjectList): LocalCatalog {
  const list = projects.map(({ projectId, name }) => ({ path: projectId, name }))
  if (settings.project && !list.some(p => p.path === settings.project)) {
    list.unshift({ path: settings.project, name: basename(settings.project) })
  }
  return {
    projects: list.map(p => ({ ...p, id: createHash('sha256').update(p.path).digest('base64url'),
      isolation: 'auto', conflictPolicy: settings.workspaceConflictPolicy ?? 'parallel' })),
    profiles: routes(settings).filter(p => p.enabled !== false).flatMap(p => {
      const choices = (p.modelProfiles ?? []).map(({ id, alias, model, serviceId, effort, fast, permissionMode }) =>
        ({ routeId: p.id, profile: alias || id, model, serviceId, effort, fast, permissionMode }))
      return choices.length ? choices : [{ routeId: p.id, model: 'defaultModel' in p ? p.defaultModel : undefined }]
    }),
  }
}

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
  async function status(action: PhoneAdmin['action'] = { kind: 'list' }) {
    const result = Promise.withResolvers<Extract<PhoneNotice, { type: 'phone.devices' }>>()
    const link = await openManagement(directory, action, notice => {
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
    async catalogChanged(...args: Parameters<typeof phoneCatalog>) { await manage({ ...phoneCatalog(...args), kind: 'catalog' }) },
    async remote(action: Extract<PhoneAdmin['action'], {kind:'remoteSecrets'|'remoteRelaySign'}>) {
      const result=Promise.withResolvers<PhoneNotice>()
      const link=await openManagement(directory, action,result.resolve)
      const timeout=setTimeout(()=>link.close(),5000)
      void link.closed.then(()=>result.reject(Error('引擎已断开')))
      return result.promise.finally(()=>{clearTimeout(timeout);link.close()})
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
      const link = pending = await openManagement(directory, { kind: 'invite', address, name: hostname(), copied }, notice => {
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
