import { Alert } from 'react-native'
import type { Client } from './client'
import type { Session } from './tasks'

export function confirmDelete(client:Client,row:Session,close:()=>void) {
  const ids = new Set([row.session])
  let size
  do {
    size = ids.size
    for (const r of client.summary.sessions) if (r.parentSessionId && ids.has(r.parentSessionId)) ids.add(r.session)
  } while (size!==ids.size)
  const trees = client.summary.sessions.some(r=>ids.has(r.session) && r.isolation==='worktree')
  Alert.alert('永久删除聊天？','将停止任务并一并删除关联子会话，所有设备同步，无法撤销。项目源码和外部原生历史保留。'+
    (trees?'将清理干净的独立工作树，保留有改动的工作树。':''),[
    {text:'取消',style:'cancel'},
    {text:'永久删除',style:'destructive',onPress:()=>{
      void client.tool({kind:'delete',session:row.session,external:row.external}).then(close,
        e=>Alert.alert('删除失败',e.message==='has-dependents'?'仍有其他任务依赖此聊天。':e.message))
    }},
  ])
}
