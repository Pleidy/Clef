import { t } from '../../renderer/language'
import { useEffect, useState } from 'react'
import { Button, ChevronRight, Copy, Globe, Info, Input, KeyRound, StatusDot } from '@clef/desktop-ui'
import { useCompact } from '../../renderer/shell'
import type { RelayStatus } from '@clef/contracts'

const reasons = () => ({
  address: t('请检查 WSS 地址和中继路径。', 'Check the WSS address and relay path.'),
  secret: t('部署口令应为 64 位十六进制字符。', 'Use a 64-character hexadecimal deployment secret.'),
  keychain: t('无法读取部署口令，请检查系统钥匙串或重新录入。', 'Check Keychain or enter the deployment secret again.'),
  auth: t('中继拒绝登记，请核对部署口令。', 'Registration rejected. Check the deployment secret.'),
  network: t('连接中断，请检查引擎、网络、证书和反向代理。', 'Check the engine, network, certificate and reverse proxy.'),
  device: t('无法读取手机配对密钥，请检查钥匙串。', 'Cannot read the pairing key. Check Keychain.'),
  storage: t('无法读取中继设置或设备记录。', 'Cannot read relay settings or device records.'),
})

function description(value: RelayStatus | undefined, compact: boolean) {
  if (!value) return t('等待引擎状态', 'Waiting for status')
  if (value.status === 'unconfigured') return t('未配置', 'Not configured')
  if (value.status === 'connected') return (compact ? t('已连接', 'Connected') : t('服务器已连接', 'Server connected')) + ' · ' + value.latencyMs + ' ms'
  if (value.status === 'connecting') return t('正在连接中继…', 'Connecting…')
  return value.reason ? reasons()[value.reason] : t('中继连接失败', 'Relay connection failed')
}

export function RelayForm({ api, initialAddress, run, visible }: {
  visible: boolean
  api: typeof import('./api').api
  initialAddress: string
  run(action: () => Promise<string>): Promise<void>
}) {
  const [address, setAddress] = useState(initialAddress)
  const [saved, setSaved] = useState(initialAddress)
  const [state, setState] = useState<RelayStatus>()
  const compact = useCompact()
  const [expanded, expand] = useState(false)
  useEffect(() => { if (visible) return api.onRelay(setState) }, [api, visible])
  useEffect(() => {
    setAddress(initialAddress)
    setSaved(initialAddress)
  }, [initialAddress])

  function save(data: FormData) {
    return run(async () => {
      await api.saveRelay(address, String(data.get('password')))
      setSaved(address)
      return t('已保存。换址时，每台手机确认保存新凭据后才会断开旧中继。更换口令后需重新下发凭据或重新配对。', 'Saved. Each phone stays on the old relay until it confirms the new credentials. If the secret changed, reissue credentials or pair again.')
    })
  }

  function test() {
    return run(async () => {
      const result = await api.testRelay()
      if (result.status === 'unavailable') return result.reason ? reasons()[result.reason] : t('请先完成中继设置。', 'Set up the relay first.')
      return `${t('测试成功 · 中继', 'Test passed · Relay')} · ${result.latencyMs} ms`
    })
  }

  const connected = saved && state?.status === 'connected'
  const status = <span aria-live="polite" className={'pref-status' + (connected ? compact ? ' completed' : ' completed pill' : '')}>
    {connected && <StatusDot state="completed"/>}{saved ? description(state, compact) : t('未配置', 'Not configured')}
  </span>
  return <>
    {compact ? <button type="button" className="pref-row relay-toggle" aria-expanded={expanded} onClick={() => expand(!expanded)}>
      <Globe size={16}/><b className="stretch">{t('中继', 'Relay')}</b>{status}<ChevronRight size={13}/>
    </button> : <div className="pref-head"><h2>{t('中继', 'Relay')}</h2>{status}</div>}
    {state?.devices.filter(d => d.awaitingConfirmation).map(({ deviceId }) => <div className="entry" key={deviceId}>
      <div className="row"><strong>{t('等待手机确认新中继', 'Waiting for the phone to confirm the new relay')}</strong>
        <code>{deviceId}</code></div>
      <p>{t('请打开手机 App。确认前保留旧中继连接。若旧中继已停，请通过局域网连接或重新配对。',
        'Open the phone app. The old relay stays connected until confirmation. If it is offline, connect over the LAN or pair again.')}</p>
    </div>)}
    <div hidden={compact && !expanded}>
      <section className="cf-card pref-card relay-card">
        <form action={save} autoComplete="off">
          <div className="pref-fields">
            <div><span className="pref-label">{t('地址', 'Address')}</span>
              <Input leading={<Globe size={16}/>} type="url" aria-label={t('地址', 'Address')} required pattern="wss://.+" value={address}
                placeholder="wss://relay.example.com/clef" onChange={event => setAddress(event.target.value)}/>
            </div>
            <div><span className="pref-label">{t('部署口令', 'Deployment secret')}</span>
              <Input leading={<KeyRound size={16}/>} type="password" name="password" required autoComplete="new-password"
                aria-label={t('部署口令', 'Deployment secret')} placeholder={saved ? '••••••••••••••••' : undefined}
                pattern="[0-9a-fA-F]{64}" title={t('请输入服务器生成的 64 位十六进制口令', 'Enter the 64-character hexadecimal secret generated on the server')}/>
            </div>
          </div>
          <div className="pref-row">
            <button className="pref-bare" type="button" onClick={() => run(async () => {
              await api.copyRelayInstructions()
              return t('已复制部署说明，其中只包含示例域名。', 'Copied instructions with an example domain.')
            })}><Copy size={15}/>{t('复制部署说明', 'Copy instructions')}</button>
            <span className="stretch"/>
            <Button disabled={!saved || address !== saved} onClick={test}>{t('测试连接', 'Test connection')}</Button>
            <Button type="submit">{t('保存中继', 'Save relay')}</Button>
          </div>
        </form>
      </section>
      <div className="pref-hint"><Info size={14}/>{t('测试连接只检查电脑到中继的链路。要验证手机访问，请关闭手机 Wi-Fi，经中继打开 Clef 后刷新状态。',
        'The test covers this Mac’s connection only. Turn off Wi-Fi on your phone, open Clef via the relay and refresh status to verify remote access.')}</div>
    </div>
    {state?.devices.filter(d => d.pending).map(({ deviceId }) => <div className="row" key={deviceId}>
      <code>{deviceId}</code><span>{t('主机已拒绝，中继待同步', 'Revoked locally. Relay sync pending.')}</span>
    </div>)}
  </>
}
