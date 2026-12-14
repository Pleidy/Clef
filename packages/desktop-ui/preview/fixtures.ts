import type { Decision, MessageBlock, ProviderCapabilities } from '@clef/contracts'
import type { SessionRecord } from '../src/records.ts'
import { blockKey } from '../src/blocks.ts'

export const files = ['src/cache/index.ts', 'src/cache/policy.ts', 'src/cache/store.ts', 'tests/cache.test.ts', 'docs/cache design.md']
export function capabilities(model?: string): ProviderCapabilities {
  const base = {
    routeId: 'sample', route: { kind: 'native', driver: 'codex', transport: 'app-server' } as const,
    models: ['Atlas Pro', 'Atlas Mini'], permissionModes: ['ask', 'read-only', 'full-access'],
  }
  return model === 'Atlas Mini' ? { ...base, features: ['interrupt'], commands: ['help'] }
    : { ...base, efforts: ['high', 'medium', 'low'], commands: ['compact', 'review', 'status', 'help'],
      features: ['fast', 'interrupt', 'steer', 'imageInput', 'fileInput'] }
}

export function sample(locale: 'zh-CN' | 'en') {
  const t = (cn: string, en: string) => locale === 'en' ? en : cn
  const frame = (blockId: string, kind: MessageBlock['kind'], text: string): MessageBlock =>
    ({ sessionId: 's1', turnId: 'turn1', messageId: 'm1', blockId, kind, version: 1, mode: 'final', text })
  const summary = t('读取缓存时只检查了键是否存在，还需要比较过期时间。', 'The lookup checks key presence but ignores expiration.')
  const title = t('缓存策略', 'Cache policy')
  const plan = t('- [x] 复现过期缓存命中\n- [x] 更新读取逻辑\n- [ ] 验证并发访问',
    '- [x] Reproduce stale reads\n- [x] Update cache lookup\n- [ ] Verify concurrent requests')
  const blocks = [
    frame('summary', 'reasoningSummary', summary), frame('plan', 'plan', plan),
    frame('check', 'tool', 'pnpm typecheck'), frame('test', 'tool', 'pnpm test cache'),
    frame('a', 'text', '## ' + title + '\n\n' + t('读取前先比较 **过期时间**。过期时返回 `undefined`，由调用方重新加载数据。',
      'Check **expiration** before reading. Return `undefined` for stale entries so the caller can reload.') +
      '\n\n```ts\nexport function read(key: string) {\n  const entry = cache.get(key)\n'),
    frame('b', 'text', '  if (!entry || entry.expiresAt <= Date.now()) return undefined\n  return entry.value\n}\n```'),
  ]
  const tools = new Map([
    [blockKey(blocks[2]), { status: 'success' as const, startedAt: 500, endedAt: 2700, output: 'tsc --noEmit\nDone in 2.2s' }],
    [blockKey(blocks[3]), { status: 'failed' as const, startedAt: 2750, endedAt: 7020,
      error: t('并发读取测试失败，预期调用 1 次，实际调用 2 次。', 'Concurrent read failed. Expected 1 call, received 2.'),
      output: 'FAIL  tests/cache.test.ts:84\n  × deduplicates simultaneous requests\n    Expected 1, received 2' }],
  ])
  const decisions: Decision[] = [{ requestId: 'r1', attemptId: 'a1', turnId: 'turn1', revision: 1,
    prompt: { kind: 'question', text: t('并发请求是否应共享同一次回源？', 'Should concurrent requests share one fetch?') },
    risk: 'normal', requestedAt: 12, impact: '', state: { status: 'pending' } }]

  const sessions: SessionRecord[] = [
    { sessionId: 's-21', title: t('优化首页加载', 'Improve page load'), pinned: true, status: 'active',
      provider: 'Codex', activeChildren: 2, origin: 'main' },
    { sessionId: 's-32', title, status: 'waiting', provider: 'Claude', origin: 'delegated', parentSessionId: 's-21' },
    { sessionId: 's-46', title, status: 'idle', provider: 'Codex', origin: 'main', unmerged: true },
    { sessionId: 's-58', title: t('检查请求去重', 'Check deduplication'), status: 'idle', provider: 'Claude', origin: 'main' },
    { sessionId: 's-61', title: t('对比采样日志', 'Compare trace logs'), status: 'idle', provider: 'OpenCode', origin: 'main', external: true },
    { sessionId: 's-73', title: t('补充接口文档', 'Document API'), status: 'idle', provider: 'Claude', origin: 'provider' },
    { sessionId: 's-77', title: t('清理旧的缓存配置', 'Remove obsolete cache settings'), status: 'archived', provider: 'Codex', origin: 'main' },
  ].map((row, i) => ({ ...row, updatedAt: new Date(2026, 11, 7, 17 - i, 35).getTime(),
    projectId: i < 4 ? 'web' : 'api', projectName: i < 4 ? 'Atlas Web' : 'Atlas API' } as SessionRecord))
  return { blocks, tools, decisions, sessions, title }
}

export const patch = `diff --git a/src/cache/index.ts b/src/cache/index.ts
index cfe0863..41cbb01 100644
--- a/src/cache/index.ts
+++ b/src/cache/index.ts
@@ -9,8 +9,11 @@ const cache = new Map()
 export function read(key: string) {
-  return cache.get(key)
+  const entry = cache.get(key)
+  if (!entry) return
+  if (entry.expiresAt <= Date.now()) return
+  return entry.value
 }

 export function write(key, value, ttl) {
-  cache.set(key, value)
+  const expiresAt = Date.now() + ttl
+  cache.set(key, { value, expiresAt })
 }
@@ -24,4 +28,4 @@ export function clear() {
 export function has(key: string) {
-  return cache.has(key)
+  return read(key) !== undefined
 }
diff --git a/tests/cache.test.ts b/tests/cache.test.ts
--- a/tests/cache.test.ts
+++ b/tests/cache.test.ts
@@ -1 +1,3 @@
 import { read } from '../src/cache'
+
+it('misses', () => expect(read('x')).toBeUndefined())`

export function chart(color: string, variant: number) {
  const curve = variant ? 'M0 160L50 145L90 164L140 80L180 120L240 88L290 48L335 70L400 44'
    : 'M0 70L60 102L110 68L150 128L200 112L240 162L290 136L340 180L400 170'
  return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 220">
    <defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="${color}" stop-opacity=".42"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>
    <rect width="400" height="220" fill="#172234"/>
    <path d="M0 55H400M0 110H400M0 165H400" stroke="#374454"/>
    <path d="${curve}V220H0Z" fill="url(#g)"/><path d="${curve}" fill="none" stroke="${color}" stroke-width="5"/></svg>`)
}
