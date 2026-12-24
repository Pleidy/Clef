import { easeLayout } from './Motion'
import { useState, type ReactNode } from 'react'
import { Pressable, Text, TextInput, View, useWindowDimensions } from 'react-native'
import { colors } from './theme'
import { Icon, orange, s } from './ui'

type Field = { label: string, options?: string[], free?: boolean, required?: boolean }

export function Questions({ fields, disabled, direct, submit, children }: {
  fields: Field[], disabled: boolean, direct: boolean, submit(values: string[]): void, children?: ReactNode
}) {
  const {fontScale}=useWindowDimensions()
  const [collapsed, collapse] = useState(false)
  const [page, go] = useState(0)
  const [values,setValues]=useState<{choice?:string,text?:string}[]>([])
  const answers = fields.map((_,i)=>values[i]?.text ?? values[i]?.choice ?? '')
  function answer(value:{choice?:string,text?:string}){
    const next=values.slice()
    next[page]=value
    setValues(next)
  }
  const multi = fields.length > 1
  const field = fields[page]
  const last = page === fields.length - 1
  const title = field.label
  const valid = (entry: Field, i: number) => !entry.required || !!answers[i]?.trim()
  const ready = !disabled && (last ? fields.every(valid) : valid(field, page))
  return <View style={{gap:4,paddingBottom:collapsed ? 0 : 8}}>
    <Pressable accessibilityRole="button" accessibilityState={{expanded:!collapsed}} hitSlop={4}
      accessibilityLabel={(collapsed ? '展开提问，' : '收起提问，') + title}
      style={[s.row,{minHeight:44,gap:8,paddingHorizontal:8}]} onPress={()=>{easeLayout();collapse(!collapsed)}}>
      {collapsed && <Icon name="hand.raised" color={orange} size={16}/>}
      <Text numberOfLines={collapsed && fontScale<=1 ? 1 : undefined} style={[collapsed ? s.caption : s.text,{flex:1,fontWeight:collapsed?'400':'600'}]}>
        {collapsed ? '等你回答 · ' + title : multi ? (page+1)+' / '+fields.length : title}
      </Text>
      <Icon name={collapsed?'chevron.up':'chevron.down'} color={colors.muted} size={14}/>
    </Pressable>
    {!collapsed && <>
      {multi && <Text style={[s.text,{paddingHorizontal:8,marginBottom:8,fontWeight:'600'}]}>{title}</Text>}
      {field.options?.map((option,i)=>{
        const selected = values[page]?.choice === option
        const color = selected ? colors.blue : colors.ink
        return <Pressable key={i} disabled={disabled} accessibilityRole="button" accessibilityState={{selected,disabled}}
          accessibilityLabel={(i+1)+'，'+option} accessibilityHint={direct?'选中并发送':undefined}
          style={({pressed})=>[s.row,{gap:8,minHeight:44,paddingHorizontal:12,paddingVertical:8,borderRadius:12,
            backgroundColor:selected||pressed ? colors.selection : colors.rail}]}
          onPress={()=>{
            answer({choice:option})
            if (direct) submit([option])
          }}>
          <Text style={[s.caption,{color:selected?colors.blue:colors.muted}]}>{i+1}</Text>
          <Text style={[s.text,{flex:1,color}]}>{option}</Text>
          {selected && <Icon name="checkmark" size={16} color={colors.blue}/>}
        </Pressable>
      })}
      {field.free && <TextInput placeholderTextColor={colors.muted} key={page} multiline editable={!disabled} accessibilityLabel={title}
        placeholder="写下回答" value={values[page]?.text ?? ''} onChangeText={text=>answer({text})} style={[s.input,{maxHeight:112,padding:12}]}/>}
      {(!direct || field.free) && <View style={[s.row,{gap:8,flexWrap:'wrap'}]}>
        {multi && <Pressable accessibilityRole="button" style={s.tap} disabled={!page} onPress={()=>go(page-1)}>
          <Text style={[s.text,{color:page ? colors.blue : colors.muted}]}>上一题</Text></Pressable>}
        <Text style={[s.caption,{flex:1,textAlign:'center'}]}>{multi && !last ? '最后一题统一提交' : ''}</Text>
        <Pressable accessibilityRole="button" style={s.tap} disabled={!ready} onPress={()=>last ? submit(answers) : go(page+1)}>
          <Text style={[s.text,{color:ready ? colors.blue : colors.muted}]}>{last ? '提交回答' : '下一题'}</Text>
        </Pressable>
      </View>}
      {children}
    </>}
  </View>
}
