import type { ReactNode } from 'react'
import { FileChanges } from './FileChanges'
import { Questions } from './Questions'
import { Alert, Pressable, Text, View } from 'react-native'
import type { Decision } from '@clef/contracts'
import { decisionKey, type Client } from './client'
import { approval, directAnswer, questions } from './approval'
import { useDisclosure } from './Reader'
import { checkLabel } from './timeline'
import { colors } from './theme'
import { Button, Icon, orange, s } from './ui'

export function Decide({ client, request, children }: { client: Client, request: Decision, children?: ReactNode }) {
  const { prompt, risk } = request
  const [details, showDetails] = useDisclosure()
  const direct=directAnswer(request)
  const card = prompt.kind === 'approval' && approval(prompt.text)
  const form = prompt.kind === 'form' && questions(prompt)
  const raw = request.impact || prompt.text
  const { checks, sessionId } = client.summary.decisions.find(r => JSON.stringify(decisionKey(r.decision)) === JSON.stringify(decisionKey(request))) ?? {}
  const disabled = !client.canDecide || client.busy(request)
  function worktree(kind: 'merge' | 'discard') {
    if (prompt.kind !== 'worktree' || !prompt.preview.files) return
    const label = kind === 'merge' ? '合并' : '放弃'
    Alert.alert('确认' + label + '变更？', '电脑将再次核对分支和提交。', [
      { text: '取消', style: 'cancel' },
      { text: label, style: kind === 'discard' ? 'destructive' : 'default',
        onPress: () => client.decide(request, { kind, preview: prompt.preview }) },
    ])
  }
  const riskLabel = risk === 'high' ? '高风险' : '普通风险'
  const detailsButton = <Pressable accessibilityRole="button" accessibilityState={{expanded:details}} hitSlop={4}
    style={[s.row,{minHeight:36,gap:8}]} onPress={showDetails}>
    <Text style={s.caption}>查看原始请求</Text><Icon name={details ? 'chevron.up' : 'chevron.right'} size={12}/>
  </Pressable>
  const original = details && <View style={s.inset}>
    <Text selectable style={s.mono}>{raw}</Text>
    <Text style={s.caption}>手机和电脑同步处理，最先送达的有效决定生效。</Text>
    {children}
  </View>
  const status = disabled && <Text style={s.caption}>{client.busy(request) ? '等待电脑确认' : client.online ? '此设备为只读' : '离线 · 决定未送达'}</Text>
  const reject = <Pressable accessibilityRole="button" disabled={disabled} style={[s.tap,{flexGrow:1,paddingHorizontal:8,backgroundColor:colors.rail,borderRadius:12}]}
    onPress={()=>client.decide(request,{kind:'reject'})}><Text style={s.text}>拒绝</Text></Pressable>
  if (prompt.kind === 'question' || form) {
    const fields = form ? form.fields.map(f=>({label:f.label+(f.required?' *':''), required:f.required,
      options:f.type==='boolean'?['是','否']:f.options, free:f.type==='text'})) :
      [{label:prompt.text,options:prompt.kind==='question'?prompt.options:undefined,required:true,free:true}]
    return <Questions fields={fields} disabled={disabled} direct={direct} submit={answers=>{
      if (!form) return client.decide(request,{kind:'reply',text:answers[0]})
      const values: Record<string, string | boolean> = {}
      form.fields.forEach((field,i)=>{
        if (answers[i]) values[field.fieldId] = field.type==='boolean' ? answers[i]==='是' : answers[i]
      })
      client.decide(request,{kind:'form',values})
    }}>
      {form && form.title !== '请逐项回答' && <Text style={s.caption}>{form.title}</Text>}
      <View style={[s.row,{gap:8,flexWrap:'wrap'}]}><Text style={[s.caption,{flex:1}]}>{riskLabel}</Text>{detailsButton}{form && reject}</View>
      {original}{status}
    </Questions>
  }
  if (prompt.kind === 'approval' && card) {
    const command = card.lines.find(line=>line.label==='命令')
    const cwd = card.lines.find(line=>line.label==='工作目录')
    return <View style={{gap:8,paddingVertical:12}}>
      <View style={[s.row,{paddingHorizontal:8,gap:8}]}>
        <Icon name="hand.raised" color={orange} size={16}/>
        <Text style={[s.text,{flex:1,fontWeight:'600'}]}>{command ? '允许运行命令吗？' : card.title}</Text>
        <Text style={[s.caption,risk==='high' && {color:orange}]}>{riskLabel}</Text>
      </View>
      {card.lines.filter(l=>l!==command && l!==cwd).map((line,index)=>
        <Text key={index} selectable style={[line.code ? s.mono : s.text,{paddingHorizontal:8}]}>
          {line.label==='原因' ? '' : line.label+' · '}{line.value}
        </Text>)}
      {command && <Text selectable style={[s.mono,{backgroundColor:colors.rail,padding:12,borderRadius:12}]}>{command.value}</Text>}
      <View style={[s.row,{paddingHorizontal:8,gap:8}]}>
        <Text selectable style={[s.caption,{flex:1}]}>{cwd?.value}</Text>{detailsButton}
      </View>
      {original}
      {prompt.conflicts?.length ? <>
        {prompt.conflicts.map(c => <Text key={c.turnId+c.path} style={s.caption}>{c.path} 已被 {c.title} 修改，已暂停写入。</Text>)}
        <Button title="覆盖" danger disabled={disabled} onPress={()=>client.decide(request,{kind:'approve',scope:'once',conflict:'overwrite'})}/>
        <Button title="等对方本轮结束" disabled={disabled} onPress={()=>client.decide(request,{kind:'approve',scope:'once',conflict:'wait'})}/>
        <Text style={s.caption}>如需转为独立工作树，请在电脑上操作。</Text>
        <View style={s.row}>{reject}</View>
      </> : <View style={[s.row,{gap:8,flexWrap:'wrap'}]}>
        {reject}
        <Pressable accessibilityRole="button" disabled={disabled} style={[s.tap,{flexGrow:1,paddingHorizontal:8,backgroundColor:colors.ink,borderRadius:12}]}
          onPress={()=>client.decide(request,{kind:'approve',scope:'once'})}>
          <Text style={[s.text,{color:colors.surface}]}>批准一次</Text>
        </Pressable>
      </View>}
      {prompt.sessionApproval && <Pressable accessibilityRole="button" style={s.tap} disabled={disabled}
        onPress={()=>Alert.alert('允许本次会话？','授权将持续到本次会话结束。',[
          {text:'取消',style:'cancel'}, {text:'允许',onPress:()=>client.decide(request,{kind:'approve',scope:'session'})},
        ])}><Text style={s.caption}>本会话都允许</Text></Pressable>}
      {status}
    </View>
  }
  if (prompt.kind !== 'worktree') return null
  return <View style={{gap:12}}>
    <Text style={s.title}>审阅分支 · {riskLabel}</Text>
      {!!checkLabel(checks) && <Text style={[s.kicker, checks === 'failed' && { color: colors.red }]}>{checkLabel(checks)}</Text>}
      <View style={s.inset}>
        <Text style={s.caption}>来源分支</Text>
        <Text selectable style={s.mono}>{prompt.preview.branch}</Text>
        <Text selectable style={s.caption}>{prompt.preview.head}</Text>
        <Icon name="arrow.down" size={16}/>
        <Text style={s.caption}>目标分支</Text>
        <Text selectable style={s.mono}>{prompt.preview.targetBranch}</Text>
        <Text selectable style={s.caption}>{prompt.preview.targetHead}</Text>
      </View>
      {!prompt.preview.files ? <Text style={s.caption}>无法取得完整分支清单，请在电脑上重新预览。</Text> : <>
        <Text style={s.kicker}>{prompt.preview.files.length} 个文件变更</Text>
        <FileChanges merge files={prompt.preview.files} client={client} session={sessionId} turn={request.turnId}/>
      </>}
      <Text style={s.caption}>合并会更新目标分支，放弃会保留工作树及其变更。由电脑核对版本后执行。</Text>
      <Button title={'合并到 ' + prompt.preview.targetBranch} onPress={() => worktree('merge')} disabled={disabled || !prompt.preview.files}/>
      <Button title="放弃合并" danger onPress={() => worktree('discard')} disabled={disabled || !prompt.preview.files}/>
    {status}
  </View>
}
