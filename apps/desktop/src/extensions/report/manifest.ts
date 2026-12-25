import type { Manifest } from '../manifest'

export const manifest = {
  id:'report',
  name:['实时上报', 'Live reporting'],
  summary:['向所选服务上报生成速度、用量和活跃情况。', 'Share generation speed, usage and activity with your chosen service.'],
  keywords:'Agent Speed Codex Radar 速蹬雷达 排行榜 昵称 实时上报 live reporting',
  requires:['usage'],
  data:{
    files:['live-report.json'],
    settings:[],
    services:['report'],
    storage:[],
    description:['将删除本机的上报服务、昵称、发送偏好和设备密钥。服务端记录会保留。', 'This deletes saved services, nicknames, sharing preferences and device keys on this Mac. Records on the server will remain.'],
  },
} as const satisfies Manifest
