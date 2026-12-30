import type { Manifest } from '../manifest'

export const manifest = {
  id: 'connector',
  name: ['ChatGPT 连接器', 'ChatGPT connector'],
  summary: ['通过 OAuth 将 ChatGPT 连接到本机 Clef，派发任务、查看进度并验收改动。',
    'Connect ChatGPT to Clef with OAuth to dispatch tasks, track progress and review changes.'],
  keywords: 'ChatGPT 6 Pro MCP OAuth Tailscale Funnel 远程 连接器 配对 工作树 connector',
  requires: [],
  data: {
    files: ['connector.json', 'connector-oauth.json'], settings: [], services: [], storage: [],
    description: ['将删除连接器设置并吊销所有 ChatGPT 授权。', 'This deletes connector settings and revokes all ChatGPT authorizations.'],
  },
} as const satisfies Manifest
