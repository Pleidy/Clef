import { Pressable, Text, View } from 'react-native'
import type { PhoneActivity, ExternalFileChange, ExternalTool } from '@clef/contracts'
import { describe, type ProcessAction } from '@clef/product/process'
import { useState } from 'react'
import { colors } from './theme'
import { Icon, s } from './ui'
import { duration } from './reading'

export type Row = ProcessAction & {id?:string,error?:string, additions?:number, deletions?:number}
export function action(step:PhoneActivity['steps'][number]):Row {
  const {tool,title,detail,command,state,durationMs,error,output,additions,deletions}=step
  return {id:step.id,name:tool || (title==='搜索'?'search':title),value:detail || command || tool || title,status:state,
    command,ms:durationMs,error,output,additions,deletions}
}
export function recorded(tools:(Omit<ExternalTool,'status'> & {status:string})[], outputs?:Record<string,string>, files?:ExternalFileChange[]):Row[] {
  return tools.map(({name,summary,status,durationMs},index)=>({name,status,value:summary,ms:durationMs,
    command:/^(bash|exec_command|shell|shell_command|run_command|run_shell_command)$/i.test(name)?summary:undefined,
    ...files?.find(f=>summary.includes(f.path)),output:outputs?.[index]}))
}
export function Step({item:a}:{item:Row}) {
  const [open,show]=useState(false)
  const {label,examples}=describe([a])
  const failed=a.status==='failed'
  const pending=a.status==='running'||a.status==='in_progress'
  const done=a.status==='done'||a.status==='completed'
  const state=failed?'失败':pending?'进行中':a.status==='stopped'?'已中断':a.status==='skipped'?'已跳过':done?'已完成':'待处理'
  return <View>
    <Pressable accessibilityRole="button" accessibilityState={{expanded:open}} onPress={()=>show(!open)} style={[s.row,{minHeight:52,gap:12}]}>
      <Icon name={failed?'exclamationmark.circle':done?'checkmark.circle.fill':pending?'waveform':'circle'}
        color={failed?colors.red:done?colors.green:colors.muted} size={16}/>
      <Text numberOfLines={2} style={[s.text,{flex:1}]}>{label}{examples?' '+examples:''}{!done?' · '+state:''}</Text>
      {a.ms!=null && <Text style={s.caption}>{a.ms<1000?a.ms+' 毫秒':duration(Math.floor(a.ms/1000))}</Text>}
      <Icon name={open?'chevron.down':'chevron.right'} size={12} color={colors.muted}/>
    </Pressable>
    {open && <View style={s.inset}>
      <Text selectable style={a.command?s.mono:s.text}>{a.command || a.value}</Text>
      <Text style={s.caption}>{state}
        {a.additions!=null && <Text style={{color:colors.green}}> +{a.additions}</Text>}
        {a.deletions!=null && <Text style={{color:colors.red}}> −{a.deletions}</Text>}
      </Text>
      {!!a.error && <Text selectable style={[s.caption,{color:colors.red}]}>{a.error}</Text>}
      {!!a.output && <Text selectable style={s.mono}>{a.output}</Text>}
    </View>}
  </View>
}
