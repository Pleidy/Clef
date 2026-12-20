import { useEffect, useState } from 'react'
import { pairingLabel } from '@clef/client-runtime'
import { phoneLabel, phoneNote } from './phone-label'
import {
  Button,
  Tag,
  Monitor,
  Camera,
  Mic,
  MousePointer2,
  BatteryCharging,
  Smartphone,
  ChevronDown,
  Info,
  CircleCheck,
  QrCode,
  RefreshCw,
  SlidersHorizontal,
  FolderOpen,
  Unplug,
  StatusDot,
} from '@clef/desktop-ui'
import type { Permission, RemoteConfig, RemoteStatus } from '../ports'
import { t } from './language'

const api = window.clef

function videoStage(stats: RemoteStatus['telemetry']) {
  const [key, code] = (stats?.stage || 'handshake').split(':')
  const labels: Record<string, string> = {
    handshake: t('握手成功', 'Connected'),
    off: t('仅触控板', 'Trackpad only'),
    waiting: t('正在准备采集', 'Starting capture'),
    captureReady: t('等待首帧', 'Waiting for video'),
    sending: t('正在发送画面', 'Streaming'),
    receiving: t('手机等待首帧', 'Waiting on phone'),
    decoding: t('手机正在解码', 'Decoding'),
    displaying: t('正在显示首帧', 'Presenting'),
    playing: t('画面已显示', 'Video visible'),
    display: t('找不到显示器', 'Display unavailable'),
    capture: t('采集失败，请重试', 'Capture failed'),
    permission: t('请允许屏幕录制', 'Allow screen recording'),
    crop: t('画面裁剪失败', 'Crop failed'),
    encoder: t('编码失败', 'Encoder failed'),
    decode: t('手机解码失败', 'Decoder failed'),
    transport: t('手机未收到视频', 'Video unavailable'),
    metadata: t('手机未收到画面信息', 'Missing stream info'),
    assembly: t('视频分片不完整', 'Missing fragments'),
    render: t('手机显示失败', 'Presentation failed'),
  }
  return [labels[key] ?? t('等待画面', 'Waiting'), stats?.codec?.toUpperCase(), code].filter(Boolean).join(' · ')
}

export default function RemoteSettings({ phone }: { phone(): void }) {
  const [status, set] = useState<RemoteStatus>()
  const [error, report] = useState('')
  function run(action: Promise<unknown>) {
    report('')
    void action.catch((e) => report(e.message))
  }
  function refresh() {
    run(api.remoteStatus().then(set))
    run(api.remoteRequestPermission())
  }
  useEffect(() => {
    refresh()
    window.addEventListener('focus', refresh)
    const off = api.onRemoteStatus(set)
    return () => {
      off()
      window.removeEventListener('focus', refresh)
    }
  }, [])
  const title = (
    <div className="pref-title">
      <h1>{t('远程控制', 'Remote control')}</h1>
      <Button onClick={refresh}>
        <RefreshCw size={14} />
        {t('刷新状态', 'Refresh status')}
      </Button>
    </div>
  )
  if (!status)
    return (
      <>
        {title}
        <p>{error || t('正在读取设备…', 'Loading devices…')}</p>
      </>
    )
  const { config, devices, browserDevices, permissions, active, listening, telemetry: stats } = status
  const allowed = (id: string) => config.allowedDevices.includes(id) && !browserDevices.includes(id)
  const count = devices.filter((d) => d.access === 'control' && allowed(d.deviceId)).length
  const name = active && phoneLabel(active, devices.find((d) => d.deviceId === active)?.name || t('手机', 'Phone'))
  const tone = status.error ? 'waiting' : active ? 'completed' : listening ? 'running' : 'stopped'
  const label = status.error
    ? t('同步异常', 'Sync error')
    : active
      ? t('正在控制 · ', 'Controlled by ') + name
      : !config.enabled
        ? t('未开启', 'Off')
        : listening
          ? t('等待连接 · 端口 ', 'Listening on port ') + config.port
          : !count
            ? t('等待授权设备', 'Authorize a device')
            : t('正在启动', 'Starting')
  const checks: [Permission, typeof Camera, string, string][] = [
    [
      'screen',
      Camera,
      t('屏幕录制', 'Screen recording'),
      t('将当前显示器画面传到手机。', 'Stream this display to your phone.'),
    ],
    [
      'accessibility',
      MousePointer2,
      t('辅助功能', 'Accessibility'),
      t('允许移动指针、点击和键盘输入。', 'Enable pointer and keyboard input.'),
    ],
    [
      'speech',
      Mic,
      t('语音识别', 'Speech recognition'),
      t('在 Mac 上离线识别手机听写。', 'Transcribe dictation locally on this Mac.'),
    ],
  ]
  const grades = {
    auto: [t('自动', 'Auto'), t('根据连接质量调整清晰度与流畅度。', 'Adapt to your connection.')],
    high: [t('高清', 'High'), t('优先保留文字和图像细节。', 'Keep text and images sharp.')],
    balanced: [t('均衡', 'Balanced'), t('平衡画面细节和网络用量。', 'Balance detail and data usage.')],
    saver: [t('省流量', 'Data saver'), t('降低分辨率和帧率，减少流量。', 'Reduce resolution and frame rate.')],
  }
  return (
    <div className="remote-page">
      {title}
      <p className="pref-summary">
        {t(
          '用已配对的手机查看 Mac 画面、操作键鼠和传送文件。',
          'View this Mac, use the keyboard and pointer, and transfer files from a paired phone.',
        )}
      </p>
      <section className="cf-card pref-rows remote-hero">
        <label className="pref-row pref-item">
          <span className="pref-icon tinted">
            <Monitor size={20} />
          </span>
          <div className="stretch">
            <strong>{t('允许手机控制电脑', 'Allow remote control')}</strong>
            <p>
              {t(
                '仅限下方授权的手机。关闭后保留配对。',
                'Only authorized phones can connect. Turning this off keeps pairings.',
              )}
            </p>
          </div>
          <input
            className="switch"
            role="switch"
            type="checkbox"
            checked={config.enabled}
            onChange={(e) => run(api.remoteConfig({ enabled: e.target.checked }))}
          />
        </label>
        <div className="remote-live">
          <div className="pref-row">
            <span className={'pref-status pill ' + tone}>
              <StatusDot state={tone} />
              <span className="clip">{label}</span>
            </span>
            {active && <small>{videoStage(stats)}</small>}
          </div>
          {active && (
            <>
              <div className="remote-metrics">
                {[
                  [t('连接路径', 'Connection'), stats?.route],
                  [t('往返延迟', 'Round trip'), stats && stats.rtt + ' ms'],
                  [t('显示帧率', 'Frame rate'), stats && stats.fps + ' FPS'],
                ].map(([title, value]) => (
                  <div key={title}>
                    <small>{title}</small>
                    <strong>{value ?? '—'}</strong>
                  </div>
                ))}
              </div>
              <div className="pref-row">
                {status.canSendFiles && (
                  <Button onClick={() => run(api.remoteSendFiles())}>
                    <FolderOpen size={15} />
                    {t('发送文件到手机…', 'Send files…')}
                  </Button>
                )}
                <small className="stretch">
                  {stats?.transfer !== undefined && t('传输 ', 'Transfer ') + stats.transfer + '%'}
                </small>
                <Button tone="danger" onClick={() => run(api.remoteDisconnect())}>
                  <Unplug size={14} />
                  {t('断开控制', 'Disconnect')}
                </Button>
              </div>
            </>
          )}
          {(error || status.error) && <p role="alert">{error || status.error}</p>}
        </div>
      </section>
      <div className="pref-head">
        <h2>{t('系统权限', 'System permissions')}</h2>
        <small>{checks.filter(([k]) => permissions?.[k]).length} / 3</small>
      </div>
      <section className="cf-card pref-rows">
        {checks.map(([key, Icon, name, detail]) => (
          <div key={key} className="pref-row pref-item">
            <span className="pref-icon">
              <Icon size={17} />
            </span>
            <div className="stretch">
              <strong>{name}</strong>
              <p>{detail}</p>
            </div>
            {permissions?.[key] ? (
              <span className="pref-status pill completed">
                <CircleCheck size={13} />
                {t('已允许', 'Allowed')}
              </span>
            ) : (
              <Button onClick={() => run(api.remoteRequestPermission(key))}>
                {t('前往系统设置', 'Open Settings')}
              </Button>
            )}
          </div>
        ))}
      </section>
      <div className="pref-hint">
        <Info size={14} />
        {t(
          '本地重新编译后，若权限未生效，请在系统设置中移除并重新添加 Clef，然后退出并重新打开 Clef。',
          'After a local rebuild, remove and re-add Clef in System Settings if needed, then reopen the app.',
        )}
      </div>
      <div className="pref-head">
        <h2>
          {t('已授权设备', 'Authorized devices')}
          <Tag tone="count">{count}</Tag>
        </h2>
      </div>
      <section className="cf-card pref-rows">
        {!devices.length && (
          <div className="pref-row pref-item">
            <span className="pref-icon">
              <Smartphone size={18} />
            </span>
            <div className="stretch">
              <strong>{t('还没有配对的手机', 'No paired phones')}</strong>
              <p>{t('前往「手机与中继」扫码配对。', 'Pair via Phone & relay.')}</p>
            </div>
            <Button onClick={phone}>
              <QrCode size={14} />
              {t('扫码配对', 'Pair phone')}
            </Button>
          </div>
        )}
        {devices.map((d) => {
          const id = d.deviceId
          const reason = browserDevices.includes(id)
            ? t('网页设备不可用', 'Browser unavailable')
            : d.access === 'readOnly'
              ? t('只读设备', 'Read only')
              : ''
          const on = !reason && allowed(id)
          return (
            <label key={id} className="pref-row pref-item">
              <span className="pref-icon">
                <Smartphone size={17} />
              </span>
              <strong className="stretch clip" title={phoneLabel(id, d.name)}>{phoneNote(id) || d.name}</strong>
              <code className="pref-status">#{pairingLabel(id)}</code>
              <span className={'pref-status pill ' + (on ? 'completed' : 'stopped')}>
                {reason || (on ? t('可控制', 'Allowed') : t('未授权', 'Not allowed'))}
              </span>
              <input
                className="switch"
                role="switch"
                type="checkbox"
                disabled={!!reason}
                checked={on}
                onChange={(e) => run(api.remoteAuthorize(id, e.target.checked))}
              />
            </label>
          )
        })}
      </section>
      <div className="pref-head">
        <h2>{t('体验与画质', 'Experience & quality')}</h2>
      </div>
      <section className="cf-card pref-rows">
        <label className="pref-row pref-item">
          <span className="pref-icon">
            <BatteryCharging size={18} />
          </span>
          <div className="stretch">
            <strong>{t('控制期间接电防休眠', 'Keep awake on AC power')}</strong>
            <p>
              {t(
                '等待连接时也保持唤醒，使用电池时正常休眠。',
                'Stay awake while listening. Sleep normally on battery.',
              )}
            </p>
          </div>
          <input
            className="switch"
            role="switch"
            type="checkbox"
            checked={config.stayAwake}
            onChange={(e) => run(api.remoteConfig({ stayAwake: e.target.checked }))}
          />
        </label>
        <label className="pref-row pref-item">
          <span className="pref-icon">
            <SlidersHorizontal size={17} />
          </span>
          <div className="stretch">
            <strong>{t('默认画质预设', 'Default quality')}</strong>
            <p>{grades[config.qualityPreset][1]}</p>
          </div>
          <span className="pref-select">
            <select
              value={config.qualityPreset}
              onChange={(e) =>
                run(api.remoteConfig({ qualityPreset: e.target.value as RemoteConfig['qualityPreset'] }))
              }
            >
              {Object.entries(grades).map(([key, [name]]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
            <ChevronDown size={14} />
          </span>
        </label>
      </section>
    </div>
  )
}
