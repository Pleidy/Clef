import { randomUUID } from 'node:crypto'
import { FilePage, ProviderAdminResult, parseDesktopAdminReply, ItemPage, type FileQuery, type ProviderAdminRequest, type ItemRequest,
  ProviderHealth, ShellMessage, Welcome, type DesktopNotice, type QuickNotice, type ShellRequest, type TerminalCommand,
  type TerminalEvent, type TerminalTab } from '@clef/contracts'
import { connectUnix, localHost, desktopSocketPath, versions, type WireSession } from '@clef/wire'
import { bundleId } from '../resources'

export const consumerId = bundleId + '.notifications'

export function shellLink(directory: string, notices: (items: DesktopNotice[], quickReplies: QuickNotice[]) => void,
  output: (event: TerminalEvent) => void, preferences?: (value:import('@clef/contracts').ListPatch)=>void,
  settings?:()=>void, extra?:(event:ShellMessage)=>void,
  disconnected?:()=>void, connected?:()=>void, external?:(event:Extract<ShellMessage,{type:'desktop.external'}>)=>void) {
  let stopped=false, backoff=400
  let retry: NodeJS.Timeout | undefined
  function offline() {
    current=undefined
    disconnected?.()
    if (stopped || retry) return
    retry=setTimeout(()=>{ retry=undefined; void connect().catch(()=>{}) },backoff)
    retry.unref()
    backoff=Math.min(8000,backoff*2)
  }
  const pending = new Map<string, PromiseWithResolvers<TerminalTab[] | undefined>>()
  type Page = FilePage | ProviderAdminResult | ItemPage | Extract<ShellMessage, { type: 'desktop.activity' | 'desktop.storage' }>
  const requests = new Map<string, PromiseWithResolvers<Page>>()
  const probes = new Map<string, PromiseWithResolvers<ProviderHealth>>()
  let current: Promise<WireSession> | undefined
  function open() {
    const ready = Promise.withResolvers<WireSession>()
    let welcomed = false
    void connectUnix(desktopSocketPath(directory), {
      onMessage(value, link) {
        if (!welcomed) {
          const frame = Welcome.parse(value)
          if (frame.host !== localHost || frame.version !== versions.max) return link.close()
          welcomed = true
          backoff=400
          connected?.()
          link.send({ type: 'desktop.shell', requestId: randomUUID(), action: { kind: 'notices', consumerId } })
          ready.resolve(link)
          return
        }
        if (typeof value === 'object' && value && 'type' in value && value.type === 'provider.health') {
          const result = ProviderHealth.parse(value)
          probes.get(result.requestId)?.resolve(result)
          probes.delete(result.requestId)
          return
        }
        if (typeof value === 'object' && value && 'type' in value &&
          (value.type === 'provider.admin.result' || value.type === 'files.page' || value.type === 'item.page')) {
          const response = value.type === 'files.page' ? FilePage.parse(value) :
            value.type === 'item.page' ? ItemPage.parse(value) : parseDesktopAdminReply(value)
          requests.get(response.requestId)?.resolve(response)
          requests.delete(response.requestId)
          return
        }
        const message = ShellMessage.parse(value)
        switch (message.type) {
          case 'desktop.storage':
          case 'desktop.activity':
            requests.get(message.requestId)?.resolve(message)
            requests.delete(message.requestId)
            return
          case 'desktop.external':return external?.(message)
          case 'desktop.preferences': return preferences?.(message.value)
          case 'desktop.settings': return settings?.()
          case 'desktop.notices': return notices(message.items, message.quickReplies ?? [])
          case 'desktop.terminal': return output(message.event)
          case 'desktop.reply': {
            const request = pending.get(message.requestId)
            pending.delete(message.requestId)
            if (message.failed) request?.reject(new Error('终端操作失败'))
            else request?.resolve(message.tabs)
            return
          }
          default:return extra?.(message)
        }
      },
    }).then(async link => {
      link.send({ type: 'hello', client: 'desktop', versions })
      await link.closed
      const error = new Error('引擎未连接')
      ready.reject(error)
      if (current !== ready.promise) return
      offline()
      for (const request of [...pending.values(), ...probes.values(), ...requests.values()]) request.reject(error)
      pending.clear()
      probes.clear()
      requests.clear()
    }).catch(error => {
      if (current === ready.promise) offline()
      ready.reject(error)
    })
    return ready.promise
  }
  const connect = () => current ??= open()
  async function request(frame: FileQuery | ProviderAdminRequest | ItemRequest | ShellRequest) {
    const link = await connect()
    const pending = Promise.withResolvers<Page>()
    link.send(frame)
    requests.set(frame.requestId, pending)
    return pending.promise
  }
  let usage: {until:number;value:Promise<Page>}|undefined
  function query(frame: FileQuery): Promise<FilePage['result']>
  function query(frame: ProviderAdminRequest): Promise<ProviderAdminResult['result']>
  async function query(frame: FileQuery | ProviderAdminRequest) {
    const cmd=frame.type==='provider.admin'?frame.command:undefined
    const summary=cmd?.kind==='usage'&&!cmd.attemptId&&!cmd.runId&&!cmd.routeId
    if(summary&&(!usage||usage.until<Date.now())){
      const value=request(frame)
      usage={until:Date.now()+1500,value}
      void value.catch(()=>{if(usage?.value===value)usage=undefined})
    }
    const page = await (summary?usage!.value:request(frame))
    if (!('result' in page)) throw Error('unexpected-response')
    return page.result
  }
  return {
    query,
    async storage(reclaim: boolean) {
      const page = await request({ type: 'desktop.shell', requestId: randomUUID(), action: { kind: 'storage', reclaim } })
      if (page.type !== 'desktop.storage') throw Error('unexpected-response')
      return page.usage
    },
    async readActivity(away?: { from: number; to: number }) {
      const page = await request({ type: 'desktop.shell', requestId: randomUUID(), action: { kind: 'readActivity', away } })
      if (page.type !== 'desktop.activity') throw Error('unexpected-response')
      return page.items
    },
    async item(ref: string) {
      const parts = []
      let offset: number | null = 0
      while (offset !== null) {
        const page: Page = await request({ type: 'item.get', requestId: randomUUID(), ref, offset, maxBytes: 65536 })
        if (page.type !== 'item.page') throw Error('unexpected-response')
        parts.push(Buffer.from(page.data, 'base64'))
        offset = page.nextOffset
      }
      return JSON.parse(Buffer.concat(parts).toString()) as unknown
    },
    start() { void connect().catch(() => {}) },
    close() { stopped=true; clearTimeout(retry); void current?.then(link => link.close(), () => {}) },
    unwatch() { if (current) void this.terminal({ kind: 'watch', id: null, offset: 0 }).catch(() => {}) },
    async detect(driver: ProviderHealth['driver']) {
      const link = await connect()
      const requestId = randomUUID()
      const probe = Promise.withResolvers<ProviderHealth>()
      link.send({ type: 'provider.health.get', requestId, driver, refresh: true })
      probes.set(requestId, probe)
      return probe.promise
    },
    async terminal(action: TerminalCommand, project?: string) {
      const link = await connect()
      const requestId = randomUUID()
      const request = Promise.withResolvers<TerminalTab[] | undefined>()
      link.send({ type: 'desktop.shell', requestId, action, ...(project && { project }) })
      pending.set(requestId, request)
      return request.promise
    },
  }
}
