import { useEffect, useState } from 'react'
import { pairingLabel } from '@clef/client-runtime'
import { Button, ChevronRight, ChevronDown, Link2, Pencil, QrCode, RefreshCw, Smartphone, Tag, Wifi } from '@clef/desktop-ui'
import type { RemoteStatus, PairState, PhoneSettings as PhoneStatus } from '../ports'
import { RelayForm } from './RelayForm'
import { useTask } from './actions'
import { t } from './language'
import { phoneLabel, phoneNote, savePhoneNote } from './phone-label'

const api = window.clef

function connectionTime(time: number) {
  const date = new Date(time)
  const day = date.toDateString() === new Date().toDateString() ? t('今天', 'today at') : date.toLocaleDateString(document.documentElement.lang)
  return day + ' ' + date.toTimeString().slice(0, 5)
}

export default function PhoneSettings({ visible, remote }: { visible: boolean; remote():void }) {
  const [control,setControl]=useState<RemoteStatus>()
  useEffect(()=>{
    if(!visible)return
    void api.remoteStatus().then(setControl)
    return api.onRemoteStatus(setControl)
  },[visible])
  const [phone, setPhone] = useState<PhoneStatus>()
  const [selected, select] = useState('')
  const [copied, setCopied] = useState(false)
  const devices = phone?.devices ?? []
  const [address, setAddress] = useState('')
  const [qr, setQr] = useState('')
  const [pair, setPair] = useState<PairState>()
  const [expires, deadline] = useState(0)
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    if (!expires) return
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [expires])
  const [waiting, wait] = useState(false)
  const [action, confirm] = useState<{ deviceId: string; kind: 'readOnly' | 'revoke' }>()
  const [editing, edit] = useState<string>()
  const { busy, message, run } = useTask()
  const relay = useTask()
  const pairing = !!qr || copied || pair?.kind === 'verify'
  async function refresh() {
    const next = await api.phoneSettings()
    setPhone(next)
    select(next.addresses.find(ip => ip.address === next.address)?.address ?? next.addresses[0]?.address ?? '')
  }
  function invite(copy: boolean) {
    return run(async () => {
      setPair(undefined)
      try {
        const invitation = await api.startPair(selected, copy)
        setQr(copy ? '' : invitation)
        setCopied(copy)
        tick(Date.now())
        deadline(Date.now() + (copy && invitation !== 'copied-web' ? 600_000 : 120_000))
      } catch {
        setPair({ kind: 'failed' })
      }
      setPhone(await api.phoneSettings())
    })
  }
  useEffect(() => {
    if (!visible) return
    void run(async () => {
      setAddress((await api.getSettings()).relayAddress)
      await refresh()
    })
  }, [visible])
  useEffect(() => {
    const off = api.onPair(event => {
      setPair(event)
      deadline(0)
      setCopied(false)
      setQr('')
      wait(false)
      if (event.kind === 'active' && !document.hidden) void run(refresh)
    })
    return () => { off(); void api.cancelPair() }
  }, [])
  return <div className="phone-page">
    <div className="pref-title"><h1>{t('手机与中继', 'Phone & relay')}</h1>
      <Button disabled={busy || pairing} onClick={() => run(refresh)}><RefreshCw size={14}/>{t('刷新状态', 'Refresh status')}</Button>
    </div>
    <p className="pref-summary">{t('在同一局域网或组网内配对，外出时通过中继连接。', 'Pair on a LAN or overlay network, then use the relay when away.')}</p>
    <div className="pref-head"><h2>{t('配对手机', 'Pair phone')}</h2></div>
    <div className="pref-row phone-address">
      <label className="pref-select"><Wifi size={16}/>
        <select aria-label={t('网络入口', 'Network')} value={selected} disabled={pairing} onChange={e => select(e.target.value)}>
          {phone?.addresses.map(ip => <option value={ip.address} key={ip.address}>
            {ip.kind === 'overlay' ? t('组网', 'Overlay') : t('局域网', 'LAN')} · {ip.address} · {ip.name}
          </option>)}
        </select><ChevronDown size={13}/>
      </label>
      {selected && !pairing && (phone?.listenError || phone?.address && phone.address !== selected) &&
        <Button disabled={busy} onClick={() => run(async () => setPhone(await api.phoneSettings(selected)))}>{t('应用入口', 'Apply network')}</Button>}
      <span className="stretch"/>
      {!phone?.listenError && phone?.address && <span className="pref-row"><small>{t('直连', 'Direct')}</small>
        <code>ws://{phone.address}:{phone.port}</code></span>}
    </div>
    {phone && !phone.addresses.length && <p>{t('未发现可用入口，请连接局域网或组网。', 'Connect to a LAN or overlay network to pair.')}</p>}
    {phone?.listenError && <p role="alert">
      {t('直连监听失败', 'Direct connection failed')} · {phone.listenError.address}:{phone.listenError.port} · {phone.listenError.code}<br/>
      {phone.listenError.code === 'EADDRINUSE' ? t('端口被占用。应用入口以分配新端口。', 'Port in use. Apply the network to assign a new port.') :
        t('请选择可用地址并应用入口。', 'Select an available address and apply the network.')}
    </p>}
    {!!devices.length && phone?.address !== selected && <p>{t('更换后请同步更新手机上的地址。', 'Update the address on your phone after changes.')}</p>}
    <section className="cf-card pairing">
      <div className="pref-row">
        {pair?.kind === 'verify' ? <code className="digits stretch">{pair.code.slice(0, 3)}　 {pair.code.slice(3)}</code> : <>
          <span className="pref-icon tinted"><QrCode size={19}/></span>
          <div className="stretch"><strong>{t('扫码配对', 'Scan to pair')}</strong>
            <p>{t('配对码和网页邀请 2 分钟有效。复制的 App 直连邀请 10 分钟有效。', 'Codes and web invites last 2 minutes. Copied app invites last 10 minutes.')}</p></div>
        </>}
        {pairing ? <button className="pref-bare" onClick={() => run(async () => {
          await api.cancelPair()
          setQr('')
          setCopied(false)
          setPair(undefined)
          deadline(0)
          wait(false)
        })}>{t('取消配对', 'Cancel pairing')}</button> : <>
          <Button disabled={busy || !selected} onClick={() => invite(true)}><Link2 size={15}/>{t('复制一次性链接', 'Copy invite link')}</Button>
          <Button tone="primary" disabled={busy || !selected} onClick={() => invite(false)}>{t('生成配对码', 'Create code')}</Button>
        </>}
        {pair?.kind === 'verify' && <Button tone="primary" disabled={waiting} onClick={() => run(async () => { await api.confirmPair(pair.code); wait(true) })}>
          {waiting ? t('等待手机保存…', 'Waiting for phone…') : t('数字一致，允许配对', 'Codes match, pair')}</Button>}
      </div>
      {pair?.kind === 'verify' && <p>{t('请核对手机上的六位数字，并在两台设备上确认。', 'Compare the six digits on your phone, then confirm on both devices.')}</p>}
      {copied && <output>{t('已复制，请在手机配对页粘贴。', 'Copied. Paste on the phone pairing screen.')}</output>}
      {(qr || copied) && <p role="status">{t('等待连接','Waiting for connection')} · {Math.max(0, Math.ceil((expires - now) / 1000))} s</p>}
      {qr && <p>{qr.includes('data-entry="web"') ?
        t('用系统相机或浏览器打开网址，也可在 Clef App 内扫码。微信受限时请在外部浏览器继续。','Open in the system browser or scan in Clef. Leave WeChat if blocked.') :
        t('未检测到可信 HTTPS 配对页。请在 iPhone 的 Clef App 内扫码，微信和浏览器无法使用此码。也可以复制邀请到 App。','No trusted HTTPS page. Scan in Clef on iPhone or paste the invitation in the app. This code is unavailable in browsers.')}</p>}
      {qr && <div className="qr" aria-label={t('配对二维码', 'Pairing QR code')} dangerouslySetInnerHTML={{ __html: qr }}/>}
      {pair?.kind === 'active' && <p role="status">{t('已连接，设备可在下方撤销。','Connected. Revoke the device below.')}</p>}
      {pair?.kind === 'expired' && <p>{t('邀请已过期，请重新生成。', 'Invitation expired. Generate a new one.')}</p>}
      {pair?.kind === 'failed' && <p>{t('无法配对，请检查局域网和钥匙串权限。', 'Check local network and Keychain access.')}</p>}
    </section>
    <div className="pref-head"><h2>{t('已配对设备', 'Paired devices')}<Tag tone="count">{devices.length}</Tag></h2></div>
    {!devices.length && <p>{t('尚未配对手机。', 'No paired phones.')}</p>}
    {!!devices.length && <p className="pairing-help">{t('在手机 Clef 的「设置 → 设备与连接」核对配对编号。备注仅保存在这台 Mac 上。', 'Match the pairing ID in Clef → Settings → Devices on your phone. Notes stay on this Mac.')}</p>}
    {devices.map(d => {
      const blocked = phone?.browserDevices.includes(d.deviceId) || d.access !== 'control'
      const on = !blocked && control?.config.enabled && control.config.allowedDevices.includes(d.deviceId)
      const verified = phone?.remoteVerifiedAt[d.deviceId]
      const latest = control?.devices.find(item => item.deviceId === d.deviceId)
      const { name, lastSeenAt } = latest && (latest.lastSeenAt ?? 0) > (d.lastSeenAt ?? 0) ? latest : d
      const note = phoneNote(d.deviceId)
      const label = phoneLabel(d.deviceId, name)
      return <section className="cf-card device" key={d.deviceId}>
        <div className="pref-row">
          <span className="pref-icon"><Smartphone size={19}/></span>
          <div className="stretch">
            <div className="pref-row phone-identity">
              <strong className="clip" title={label}>{note || name}</strong>
              <code>#{pairingLabel(d.deviceId)}</code>
              <button type="button" className="pref-bare" title={t('编辑备注', 'Edit note')} aria-label={t('编辑备注 ', 'Edit note for ') + label}
                onClick={() => { confirm(undefined); edit(d.deviceId) }}><Pencil size={14}/></button>
              <Tag>{d.access === 'control' ? t('完全控制', 'Control') : t('只读', 'Read only')}</Tag>
            </div>
            <small>{note && name + ' · '}{!!lastSeenAt && t('最近连接 ', 'Last connected ') + connectionTime(lastSeenAt) + ' · '}
              {verified ? t('中继验证 ', 'Relay verified ') + connectionTime(verified) : t('中继尚未验证', 'Relay not verified yet')}</small>
            <button className="remote-jump" onClick={remote}>
              <span className={'pref-status pill ' + (on ? 'completed' : 'stopped')}>
                {t('远程控制 · ', 'Remote control · ')}
                {blocked ? t('不可用','Unavailable') : on ? t('已授权','Allowed') : t('未开启','Off')}
              </span><ChevronRight size={14}/>
            </button>
          </div>
          {d.access === 'control' && <Button onClick={() => { edit(undefined); confirm({ deviceId: d.deviceId, kind: 'readOnly' }) }}>{t('设为只读', 'Make read only')}</Button>}
          <Button tone="danger" onClick={() => { edit(undefined); confirm({ deviceId: d.deviceId, kind: 'revoke' }) }}>{t('撤销配对', 'Revoke')}</Button>
        </div>
        {editing === d.deviceId && <form className="pref-row" onSubmit={e => {
          e.preventDefault()
          savePhoneNote(d.deviceId, String(new FormData(e.currentTarget).get('note') ?? ''))
          edit(undefined)
        }}>
          <input className="stretch" type="text" name="note" autoFocus maxLength={32} defaultValue={note}
            aria-label={t('设备备注', 'Device note')} placeholder={t('添加备注，留空恢复设备名称', 'Add a note or leave blank to restore the device name')}
            onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); edit(undefined) } }}/>
          <button type="button" className="pref-bare" onClick={() => edit(undefined)}>{t('取消', 'Cancel')}</button>
          <button type="submit" className="pref-link">{t('保存', 'Save')}</button>
        </form>}
        {phone?.missingKeys.includes(d.deviceId) && <p role="alert">{t('配对凭据不可用，请检查钥匙串或撤销后重新配对。', 'Pairing key unavailable. Check Keychain or revoke access and pair again.')}</p>}
        {action?.deviceId === d.deviceId && <div className="pref-row">
          <p><strong>{label}</strong> · {action.kind === 'revoke' ? t('撤销将立即断开连接，无法抹除离线缓存。', 'Disconnects immediately. Offline caches remain.') :
            t('恢复控制权需要重新配对。', 'Pair again to regain control.')}</p>
          <Button onClick={() => confirm(undefined)}>{t('取消', 'Cancel')}</Button>
          <Button disabled={busy} onClick={() => run(async () => {
            await api.devices(action)
            await refresh()
            confirm(undefined)
          })}>{t('确认', 'Confirm')}</Button>
        </div>}
      </section>
    })}
    <output>{message}</output>
    <fieldset disabled={relay.busy}>
      <RelayForm api={api} initialAddress={address} run={relay.run} visible={visible}/>
    </fieldset>
    <output>{relay.message}</output>
  </div>
}
