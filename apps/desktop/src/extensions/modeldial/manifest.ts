import type { Manifest } from '../manifest'

export const manifest = {
  id:'modeldial',
  name:['模型评测', 'Model insights'],
  summary:['查看模型评分、稳定性和编排推荐。', 'Compare model scores, track reliability and explore orchestration recommendations.'],
  keywords:'ModelDial 能力榜单 模型对比 稳定监测 降智 编排推荐 benchmarks status',
  requires:[],
  data:{
    files:['modeldial.json'],
    settings:[],
    services:[],
    storage:[],
    description:['将删除本机的评测榜单、监测缓存、编排推荐和通知偏好。', 'This deletes cached scores, monitoring data, orchestration recommendations and alert preferences.'],
  },
} as const satisfies Manifest
