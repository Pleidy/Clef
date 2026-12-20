import type { Route } from '@clef/client-runtime'

const causes = {
  offline: ['手机未联网', '网络恢复后会自动连接。'],
  wifi: ['未连接 Wi-Fi', '这台电脑使用局域网直连，请连接电脑所在的 Wi-Fi。'],
  unreachable: ['无法到达电脑', '请确认手机和电脑在同一局域网，并检查电脑地址是否有变化。'],
  refused: ['电脑拒绝连接', '请打开电脑端 Clef，确认手机连接服务已开启，端口与下方地址一致。'],
  timeout: ['连接电脑超时', '请确认电脑已唤醒。如果已连同一 Wi-Fi，试试关闭再开启手机 Wi-Fi，并检查路由器是否隔离了设备。'],
  permission: ['无法访问本地网络', '请在 iPhone 设置中允许 Clef 访问「本地网络」。'],
  verification: ['配对验证失败', '请核对电脑地址和已授权设备。若电脑已移除此手机，请重新配对。'],
  version: ['两端版本不兼容', '请将手机和电脑上的 Clef 更新至兼容版本，再重试。'],
  data: ['同步数据不兼容', '手机无法读取电脑发来的数据。请更新两端的 Clef 后重试。'],
  storage: ['无法保存配对凭据', '请解锁 iPhone 并检查钥匙串是否可用，然后重新配对。'],
  handshake: ['未完成连接验证', '请确认连接地址指向 Clef，并在电脑端检查此手机的授权状态。'],
  interrupted: ['与电脑的连接中断', '请确认电脑已唤醒，且 Clef 仍在运行。'],
  sync: ['同步超时', '已连接到电脑，但没有收到会话列表。请检查电脑端 Clef 的运行状态。'],
  unavailable: ['无法连接电脑', '请确认电脑已开启 Clef，并核对网络和连接地址。'],
} as const
export type Cause = keyof typeof causes
export const needsAction = (cause?: Cause) => cause === 'version' || cause === 'data' || cause === 'storage' || cause === 'verification' || cause === 'permission'
export function connectionHint(cause: Cause, lanOnly: boolean) {
  if (!lanOnly && ['timeout', 'unreachable', 'wifi'].includes(cause)) {
    return ['未能连接电脑', '请检查电脑是否在线，以及直连、组网或中继地址是否可用。'] as const
  }
  return causes[cause]
}

// React Native reports a generic error event first, then passes the native reason to onclose.
// Only surface recognized conditions. Native messages may contain private addresses or tokens.
export function socketFailure(reason: string, opened: boolean, ready: boolean): Cause {
  if (/local network prohibited|local network access denied|本地网络.*(?:拒绝|禁止)/i.test(reason)) return 'permission'
  if (/connection refused|econnrefused|拒绝连接|连接被拒绝/i.test(reason)) return 'refused'
  if (/timed? out|etimedout|超时/i.test(reason)) return 'timeout'
  if (/no route to host|network is unreachable|host is down|enetunreach|ehostunreach|无法到达|不可达/i.test(reason)) return 'unreachable'
  return ready ? 'interrupted' : opened ? 'handshake' : 'unavailable'
}

// Prefer the most specific evidence across parallel routes, independent of completion order.
export function failureCause(failures: ReadonlyMap<Route, unknown>): Cause {
  const reasons = Array.from(failures.values(), reason => reason === undefined ? 'timeout' : reason)
  const priority: Cause[] = ['version', 'data', 'storage', 'verification', 'permission', 'refused', 'handshake', 'unreachable', 'timeout', 'sync', 'interrupted']
  // A stale alternate must not stop retries on a recoverable LAN or relay.
  const allBlocked = reasons.every(value => priority.some(reason => reason === value && needsAction(reason)))
  return priority.find(reason => reasons.includes(reason) && (allBlocked || !needsAction(reason))) ?? 'unavailable'
}
