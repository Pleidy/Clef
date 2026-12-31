import { File, Paths } from 'expo-file-system'
import type { ConversationTurn } from './conversation'

const file=()=>new File(Paths.document,'session-links.json')

export function sessionLinks():Record<string,string>{
  const f=file()
  return f.exists?JSON.parse(f.textSync()):{}
}

export function linkSession(session:string,upstream:string){
  file().writeSync(JSON.stringify({...sessionLinks(),[session]:upstream}))
}

export function relaySummary(title:string,turn?:Pick<ConversationTurn,'result'|'files'|'images'>,result?:string){
  const files=new Set([...(turn?.files.map(f=>f.path) ?? []),...(turn?.images.map(a=>a.path || a.name) ?? [])])
  const answer=turn?.result.join('\n') || result
  return ['接力自：'+title,answer && '结论：\n'+answer.slice(0,2000),
    files.size && '修改与交付文件：\n'+[...files].slice(0,30).join('\n')].filter(Boolean).join('\n\n')
}
