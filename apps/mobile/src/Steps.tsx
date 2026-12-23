import { Pressable, Text, View } from 'react-native'
import type { PhoneActivity, ExternalFileChange, ExternalTool } from '@clef/contracts'
import { groups, describe, type ProcessAction } from '@clef/product/process'
import { useDisclosure } from './Reader'
import { colors } from './theme'
import { Icon, s } from './ui'
import { duration } from './reading'

type Row = ProcessAction & {error?:string, additions?:number, deletions?:number}
export function action(step:PhoneActivity['steps'][number]):Row {
  const {tool,title,detail,command,state,durationMs,error,output,additions,deletions}=step
  return {name:tool || (title==='搜索'?'search':title),value:detail || command || tool || title,status:state,
    command,ms:durationMs,error,output,additions,deletions}
}
export function recorded(tools:(Omit<ExternalTool,'status'> & {status:string})[], outputs?:Record<string,string>, files?:ExternalFileChange[]):Row[] {
  return tools.map(({name,summary,status,durationMs},index)=>({name,status,value:summary,ms:durationMs,
    command:/^(bash|exec_command|shell|shell_command|run_command|run_shell_command)$/i.test(name)?summary:undefined,
    ...files?.find(f=>summary.includes(f.path)),output:outputs?.[index]}))
}
function Group({items}:{items:Row[]}) {
  const [open,toggle]=useDisclosure()
  const {label,examples}=describe(items)
  const failed=items.some(a=>a.status==='failed')
  const running=items.some(a=>a.status==='running')
  return <View>
    <Pressable accessibilityRole="button" accessibilityState={{expanded:open}} onPress={toggle} style={[s.row,{minHeight:44}]}>
      <Icon name={failed?'exclamationmark.circle':running?'ellipsis':'checkmark'} color={failed?colors.red:colors.muted} size={14}/>
      <Text numberOfLines={2} style={[s.muted,{flex:1}]}>{label} {examples}{failed?' · 失败':''}</Text>
      <Icon name={open?'chevron.up':'chevron.down'} size={12} color={colors.muted}/>
    </Pressable>
    {open && items.map((a,i)=><View key={i} style={[s.inset,{gap:5}]}>
      <Text selectable style={a.command?s.mono:s.text}>{a.command || a.value}</Text>
      <Text style={s.caption}>{a.status==='failed'?'失败':a.status==='running'?'进行中':a.status==='stopped'?'已中断':'已完成'}
        {a.ms!=null?' · '+(a.ms<1000?a.ms+' 毫秒':duration(Math.floor(a.ms/1000))):''}
        {a.additions!=null && <Text style={{color:colors.green}}> +{a.additions}</Text>}
        {a.deletions!=null && <Text style={{color:colors.red}}> −{a.deletions}</Text>}
      </Text>
      {!!a.error && <Text selectable style={[s.caption,{color:colors.red}]}>{a.error}</Text>}
      {!!a.output && <Text selectable style={s.mono}>{a.output}</Text>}
    </View>)}
  </View>
}
export function Operations({items}:{items:Row[]}) {
  return <>{groups(items).map((list,i)=><Group key={i} items={list}/>)}</>
}
