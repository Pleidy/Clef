import { useState } from 'react'
import { Text, TextInput } from 'react-native'
import type { Client } from './client'
import { ProjectPicker, projectLabels, temporary } from './ProjectPicker'
import { launchKey } from './tasks'
import { Sheet, Option } from './Sheet'
import { Button, s } from './ui'
import { colors } from './theme'

export function Handoff({client,summary,projectId,upstream,close,created}:{
  client:Client,summary:string,projectId?:string,upstream?:string,close():void,created?():void
}){
  const {projects}=client.local.catalog
  const labels=projectLabels(projects)
  const initial=projectId ?? client.local.project
  const [project,choose]=useState(projects.find(p=>p.id===initial)?.id ?? temporary)
  const [picking,pick]=useState(false)
  const [edited,edit]=useState<string>()
  const text=edited ?? summary
  function create(){
    if(client.ephemeralOpen)client.closeEphemeral()
    const key=launchKey(project)
    const existing=client.local.drafts[key]
    client.draft(key,{...existing,project,upstream,text:[existing?.text,text.trim()].filter(Boolean).join('\n\n')})
    client.project(project)
    close()
    created?.()
    client.newChat=true
    client.view()
  }
  return <Sheet backgroundColor={colors.surface} title={picking?'选择项目':upstream?'成果接力':'转交给 Mac 执行'} close={close}
    scrollable={!picking} back={picking?()=>pick(false):undefined}>
    {picking?<ProjectPicker client={client} project={project} labels={labels} choose={choose} close={()=>pick(false)}/>:<>
      <Option next icon="folder" title="目标项目" detail={labels.get(project) ?? projects.find(p=>p.id===project)?.name ?? '临时工作区'} onPress={()=>pick(true)}/>
      <Text style={s.muted}>{upstream?'接力草稿':'交接摘要'} · 可编辑</Text>
      <TextInput multiline style={[s.input,{minHeight:140,maxHeight:240,backgroundColor:colors.rail,textAlignVertical:'top'}]} value={text} onChangeText={edit}/>
      <Text style={[s.caption,{paddingVertical:12}]}>将在新任务中确认模型后发送</Text>
      <Button title="创建 Mac 任务" icon="desktopcomputer" onPress={create}/>
    </>}
  </Sheet>
}
