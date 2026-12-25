import type { Manifest } from '../manifest'

export const manifest = {
  id:'remote',
  name:['远程控制', 'Remote control'],
  summary:['用已配对的手机查看 Mac 画面、操作键鼠和传送文件。', 'View this Mac, use the keyboard and pointer, and transfer files from a paired phone.'],
  keywords:'控制电脑 触控板 键盘 手机 Tailscale remote trackpad keyboard',
  requires:['phone'],
  data:{
    files:[],
    settings:['remoteControl'],
    services:[],
    storage:[],
    description:['将删除远程控制设置和设备授权。', 'This deletes remote control settings and device permissions.'],
  },
} as const satisfies Manifest
