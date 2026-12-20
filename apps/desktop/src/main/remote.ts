import { remoteBridge, tailscale, candidates } from '@clef/remote-bridge'
import type { ShellMessage, PhoneAdmin } from '@clef/contracts'
import type { RemoteStatus, RemoteConfig, SettingsStore } from '../ports'
import type { phonePairing } from './phone'

type Snapshot = Extract<ShellMessage, { type: 'desktop.phoneDevicesSnapshot' | 'desktop.phoneDevicesChanged' }>
const defaults: RemoteConfig = {
  enabled: false,
  port: 0,
  allowedDevices: [],
  stayAwake: false,
  qualityPreset: 'auto',
}
export function eligibleDevices(state: RemoteStatus) {
  return state.devices.filter(
    (d) => d.status === 'active' && d.access === 'control' && !state.browserDevices.includes(d.deviceId),
  )
}
export function remoteController(
  path: string,
  store: SettingsStore,
  phone: ReturnType<typeof phonePairing>,
  publish: (status: RemoteStatus) => void,
  audit?: (message: string) => void,
) {
  const state: RemoteStatus = { config: defaults, devices: [], browserDevices: [], listening: false }
  let revision = -1,
    syncSeq = 0,
    stopped = false
  let sessionRevision = 0
  let authorized: string[] = []
  let pending = Promise.resolve()
  let endpoint = Promise.resolve()
  let terminating = Promise.resolve()
  let retry: NodeJS.Timeout | undefined
  function update() {
    if (!stopped) publish({ ...state })
  }
  function fail() {
    if (stopped || revision < 0) return
    pause()
    state.error = '远程控制同步失败，正在重试'
    update()
    clearTimeout(retry)
    retry = setTimeout(() => refresh(), 3000)
  }
  function announce(port: number) {
    const seq = syncSeq
    const action: Extract<PhoneAdmin['action'], { kind: 'remoteEndpoint' }> = {
      kind: 'remoteEndpoint',
      enabled: !!port,
      port,
      allowedDevices: port ? authorized : [],
      candidates: port ? candidates({ ips: [], state: 'stopped' }) : [],
    }
    function send() {
      endpoint = endpoint
        .then(async () => {
          if (seq === syncSeq && revision >= 0) await phone.status({ ...action })
        })
        .catch(() => {
          if (seq === syncSeq) fail()
        })
    }
    send()
    if (port)
      void tailscale().then((probe) => {
        if (seq !== syncSeq || !state.listening) return
        const resolved = candidates(probe)
        if (JSON.stringify(action.candidates) === JSON.stringify(resolved)) return
        action.candidates = resolved
        send()
      })
  }
  const bridge = remoteBridge(path, (event) => {
    if (stopped) return
    switch (event.type) {
      case 'audit': {
        const messages: Record<string, string> = {
          clipboardRead: '手机读取了电脑剪贴板',
          clipboardWrite: '手机更新了电脑剪贴板',
          fileSend: '正在向手机发送文件',
          fileReceive: '已收到手机文件',
          fileFailed: '文件传输已停止',
        }
        if (Object.hasOwn(messages, event.action)) audit?.(messages[event.action]!)
        return
      }
      case 'telemetry': {
        if (!state.active) return
        if (event.fps !== undefined)
          state.telemetry = {
            stage: event.stage,
            codec: event.codec,
            fps: event.fps,
            rtt: event.rtt ?? 0,
            route: event.relayed ? 'WSS' : event.udp ? 'UDP' : 'TCP',
            transfer: state.telemetry?.transfer,
          }
        else if (state.telemetry && event.transferSize !== undefined)
          state.telemetry = {
            ...state.telemetry,
            transfer: Math.round(((event.transferBytes ?? 0) * 100) / Math.max(1, event.transferSize)),
          }
        else return
        break
      }
      case 'permissions': {
        const { screen, speech, accessibility } = event
        state.permissions = { screen, speech, accessibility }
        break
      }
      case 'session':
        sessionRevision++
        state.telemetry = undefined
        state.active = event.active ? event.deviceId : undefined
        state.canSendFiles = event.active && event.features?.includes('files')
        break
      case 'offline':
        state.listening = false
        state.active = undefined
        state.error = event.fused ? '远控服务已停止，请检查安装并重新开启' : '远控服务正在重启'
        announce(0)
        break
      case 'listening':
        if (revision < 0 || !authorized.length) return
        state.listening = true
        state.error = undefined
        announce(event.port)
        if (event.port !== state.config.port) void write((c) => ({ ...c, port: event.port })).catch(fail)
        break
      case 'relayAuthRequest': {
        const { requestId, deviceId, deploymentId, nonce } = event
        if (!authorized.includes(deviceId)) return
        const seq = syncSeq
        void phone
          .remote({ kind: 'remoteRelaySign', deviceId, deploymentId, nonce })
          .then((reply) => {
            if (seq === syncSeq && reply.type === 'phone.remoteRelaySigned')
              bridge.send({
                type: 'relayAuthReply',
                requestId,
                ...('error' in reply ? { error: reply.error } : { roomId: reply.roomId, proof: reply.proof }),
              })
          })
          .catch(() => bridge.send({ type: 'relayAuthReply', requestId, error: 'offline' }))
        return
      }
      default:
        return
    }
    update()
  })
  function pause() {
    ++syncSeq
    authorized = []
    state.active = undefined
    state.listening = false
    const closing = bridge.stop()
    terminating = Promise.all([terminating, closing]).then(() => {})
    update()
  }
  function refresh(snapshot?: Extract<Snapshot, { type: 'desktop.phoneDevicesSnapshot' }>) {
    if (stopped || revision < 0) return
    const seq = ++syncSeq
    clearTimeout(retry)
    void (async () => {
      const [settings, list] = await Promise.all([store.read(), snapshot ?? phone.status()])
      if (seq !== syncSeq) return
      state.config = { ...defaults, ...settings.remoteControl }
      state.devices = list.devices.filter((d) => d.status === 'active')
      state.browserDevices = list.browserDevices
      const deviceIds = eligibleDevices(state)
        .map((d) => d.deviceId)
        .filter((id) => state.config.allowedDevices.includes(id))
      if (!state.config.enabled || !deviceIds.length) {
        state.error = undefined
        pause()
        announce(0)
        return
      }
      if (authorized.some((id) => !deviceIds.includes(id))) bridge.send({ type: 'setDevices', devices: [] })
      const result = await phone.remote({ kind: 'remoteSecrets', deviceIds })
      await terminating
      if (seq !== syncSeq) return
      if (result.type !== 'phone.remoteSecrets' || !result.devices.length) {
        state.error = '无法读取配对密钥，请检查钥匙串'
        pause()
        announce(0)
        return
      }
      authorized = result.devices.map((d) => d.deviceId)
      bridge.start({
        ...result,
        type: 'configure',
        devices: result.devices.map((item) => ({
          ...item,
          name: state.devices.find((d) => d.deviceId === item.deviceId)?.name,
        })),
        enabled: true,
        port: state.config.port,
        stayAwake: state.config.stayAwake,
        qualityPreset: state.config.qualityPreset,
      })
      update()
    })().catch(() => {
      if (seq === syncSeq) fail()
    })
  }
  function write(change: (config: RemoteConfig) => RemoteConfig) {
    const task = pending.then(async () => {
      for (let n = 0; ; n++) {
        const settings = await store.read()
        settings.remoteControl = change({ ...defaults, ...settings.remoteControl })
        try {
          await store.write(settings)
          break
        } catch (e) {
          if (n >= 3 || !(e instanceof Error) || e.message !== 'settings-changed') throw e
        }
      }
      refresh()
    })
    pending = task.catch(() => {})
    return task
  }
  function offline() {
    revision = -1
    clearTimeout(retry)
    pause()
  }
  return {
    refresh,
    offline,
    permissions: bridge.permissions,
    devices(event: Snapshot) {
      if (stopped || event.revision <= revision) return
      const initial = revision < 0
      revision = event.revision
      if (event.type === 'desktop.phoneDevicesSnapshot') {
        // A phone reconnect updates its display metadata. Leave the remote
        // bridge running when the authorized identities and access match.
        const active = event.devices.filter(d => d.status === 'active')
        if (!initial && active.length === state.devices.length &&
          active.every((d, i) => {
            const prev = state.devices[i]
            return d.deviceId === prev.deviceId && d.host === prev.host && d.generation === prev.generation &&
              d.access === prev.access && event.browserDevices.includes(d.deviceId) === state.browserDevices.includes(d.deviceId)
          })) {
          state.devices = active
          state.browserDevices = event.browserDevices
          return update()
        }
        return refresh(event)
      }
      if (event.reason !== 'activated' && authorized.includes(event.deviceId)) pause()
      refresh()
    },
    status: () => ({ ...state }),
    disconnect() {
      bridge.send({ type: 'disconnect' })
    },
    async sendFiles() {
      const deviceId = state.active,
        revision = sessionRevision
      if (!deviceId || !state.canSendFiles) throw Error('当前会话不支持文件传输')
      const { dialog } = await import('electron')
      const selection = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'] })
      if (selection.canceled) return
      if (deviceId !== state.active || sessionRevision !== revision) throw Error('会话已更换')
      bridge.send({ type: 'sendFiles', deviceId, paths: selection.filePaths })
    },
    configure(patch: Partial<Pick<RemoteConfig, 'enabled' | 'stayAwake' | 'qualityPreset'>>) {
      if (patch.enabled === false) pause()
      return write((c) => ({ ...c, ...patch }))
    },
    authorize(id: string, allowed: boolean) {
      if (allowed && !eligibleDevices(state).some((d) => d.deviceId === id)) throw Error('设备不可授权')
      if (!allowed && authorized.includes(id)) pause()
      return write((c) => ({
        ...c,
        allowedDevices: allowed
          ? [...new Set([...c.allowedDevices, id])]
          : c.allowedDevices.filter((x) => x !== id),
      }))
    },
    stop() {
      stopped = true
      if (revision >= 0)
        void phone
          .status({ kind: 'remoteEndpoint', enabled: false, port: 0, allowedDevices: [], candidates: [] })
          .catch(() => {})
      offline()
      return terminating
    },
  }
}
