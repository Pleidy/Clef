import { useEffect, useState } from 'react'
import type { SearchHit } from '@clef/contracts'
import type { Client } from './client'

const emptyHits:SearchHit[]=[]
export function useLookup(client: Client, text: string, sessionId?: string, files = false, project?: string) {
  const [page, setPage] = useState<{ query: string, hits: SearchHit[], more: boolean, note: string }>()
  const [cursor, advance] = useState<{ query: string, offset: number }>()
  const query = text.trim()
  const offset = cursor?.query === query ? cursor.offset : 0
  const enabled = files || !!query
  useEffect(() => {
    if (!enabled) { setPage(undefined); advance(undefined); return }
    if (cursor && cursor.query !== query) advance(undefined)
    let live = true
    setPage(last => ({ query, hits: offset && last?.query === query ? last.hits : [], more: false, note: '正在搜索…' }))
    const timer = setTimeout(async () => {
      try {
        const result = await client.tool(files ? { kind: 'files', project, session: sessionId, text: query, offset } :
          { kind: 'search', session: sessionId, text: query, offset })
        if (!live) return
        setPage(last => ({ query, hits: offset && last?.query === query ? last.hits.slice(0, offset).concat(result.hits) : result.hits,
          more: result.more, note: '' }))
      } catch (e) {
        if (live) setPage(last => ({ query, hits: last?.query === query ? last.hits : [], more: false, note: e instanceof Error ? e.message : '搜索失败' }))
      }
    }, offset ? 0 : 280)
    return () => { live = false; clearTimeout(timer) }
  }, [client, query, offset, sessionId, project, files, enabled, client.online])
  const current = enabled && page?.query === query ? page : undefined
  const hits = current?.hits ?? emptyHits
  return { hits, note: current?.note ?? (enabled ? '正在搜索…' : ''), more: current?.more,
    loadMore: () => advance({ query, offset: hits.length }) }
}
