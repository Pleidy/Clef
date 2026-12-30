import type { Manifest } from '../manifest'

export const manifest = {
  id:'usage',
  name:['用量与额度', 'Usage & quotas'],
  summary:['刷新只读取本地数据。下方执行端明细统计 Clef 会话，外部记录计入总览和菜单栏。', 'Refresh reads local data only. Provider details cover Clef sessions. External usage is included in Home and the menu bar.'],
  disabledSummary:['查看 Clef 和本机记录的用量，跟踪各执行端的额度。','View usage from Clef and local records, and track quotas for each provider.'],
  keywords:'统计 限额 usage quota metrics',
  requires:[],
  data:{
    files:['quota-windows.json', 'quota-windows.json.tmp', 'local-metrics.json', 'local-metrics.json.tmp', 'local-status.json', 'metrics-v1.sqlite', 'metrics-v1.sqlite-wal', 'metrics-v1.sqlite-shm'],
    settings:[],
    services:[],
    storage:[],
    description:['将删除用量索引、额度缓存和显示偏好。', 'This deletes the usage index, cached quotas and display preferences.'],
  },
} as const satisfies Manifest
