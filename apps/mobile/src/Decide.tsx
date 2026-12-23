import { FileChanges } from './FileChanges'
import { useState } from 'react'
import { Alert, Pressable, Text, TextInput, View } from 'react-native'
import type { Decision } from '@clef/contracts'
import { decisionKey, type Client } from './client'
import { approval, directAnswer, questions } from './approval'
import { useDisclosure } from './Reader'
import { checkLabel } from './timeline'
import { colors } from './theme'
import { Button, Icon, orange, s } from './ui'

export function Decide({ client, request }: { client: Client, request: Decision }) {
  const { prompt, risk } = request
  const [details, showDetails] = useDisclosure()
  const direct=directAnswer(request)
  const card = prompt.kind === 'approval' && approval(prompt.text)
  const form = prompt.kind === 'form' && questions(prompt)
  const raw = request.impact || prompt.text
  const { checks, sessionId } = client.summary.decisions.find(r => JSON.stringify(decisionKey(r.decision)) === JSON.stringify(decisionKey(request))) ?? {}
  const [text, setText] = useState('')
  const [values, setValues] = useState<Record<string, string | boolean>>({})
  const disabled = !client.canDecide || client.busy(request)
  const titles = { question: '回答问题', form: '补充信息', approval: '操作审批', worktree: '审阅分支' }
  function worktree(kind: 'merge' | 'discard') {
    if (prompt.kind !== 'worktree' || !prompt.preview.files) return
    const label = kind === 'merge' ? '合并' : '放弃'
    Alert.alert('确认' + label + '变更？', '电脑将再次核对分支和提交。', [
      { text: '取消', style: 'cancel' },
      { text: label, style: kind === 'discard' ? 'destructive' : 'default',
        onPress: () => client.decide(request, { kind, preview: prompt.preview }) },
    ])
  }
  return <View style={{ gap: 13, padding: 14, borderRadius: 16, borderWidth: 1, borderColor: risk === 'high' ? orange : colors.line }}>
    <View style={s.row}><Icon name="hand.raised.fill" color={orange}/>
      <Text style={[s.title, { flex: 1 }]}>{card ? card.title : titles[prompt.kind]}</Text>
      <Text style={[s.kicker, { color: orange }]}>{risk === 'high' ? '高风险' : '普通风险'}</Text></View>
    {card && card.lines.map(({ label, value, code }) =>
      <View key={label} style={{ gap: 6 }}>
        <Text style={s.caption}>{label}</Text>
        <Text selectable style={code ? [s.mono, s.inset] : s.text}>{value}</Text>
      </View>)}
    {prompt.kind === 'question' && <Text style={s.text}>{prompt.text}</Text>}
    {form && <Text style={s.text}>{form.title}</Text>}
    {prompt.kind !== 'worktree' && <>
      <Pressable accessibilityRole="button" accessibilityLabel="详情" style={[s.row,{minHeight:44}]} onPress={showDetails}>
        <Text style={s.kicker}>查看原始请求</Text><Icon name={details ? 'chevron.up' : 'chevron.down'} size={12}/>
      </Pressable>
      {details && <Text selectable style={[s.mono, s.inset]}>{raw}</Text>}
      <View style={s.line}/>
      <Text style={s.caption}>手机和电脑同步处理，最先送达的有效决定生效。</Text>
    </>}
    {prompt.kind === 'worktree' && <>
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
    </>}
    {prompt.kind === 'approval' && <>
      {prompt.conflicts?.length ? <>
        {prompt.conflicts.map(c => <Text key={c.turnId + c.path} style={s.caption}>{c.path} 已被 {c.title} 修改，已暂停写入。</Text>)}
        <Button title="覆盖" danger disabled={disabled} onPress={() => client.decide(request, { kind: 'approve', scope: 'once', conflict: 'overwrite' })}/>
        <Button title="等对方本轮结束" disabled={disabled} onPress={() => client.decide(request, { kind: 'approve', scope: 'once', conflict: 'wait' })}/>
        <Text style={s.caption}>如需转为独立工作树，请在电脑上操作。</Text>
      </> : <Button title="批准一次" icon="checkmark" disabled={disabled}
        onPress={() => client.decide(request, { kind: 'approve', scope: 'once' })}/>}
      {prompt.sessionApproval && <Button title="本次会话允许" quiet disabled={disabled}
        onPress={() => Alert.alert('允许本次会话？', '授权将持续到本次会话结束。', [
          { text: '取消', style: 'cancel' }, { text: '允许', onPress: () => client.decide(request, { kind: 'approve', scope: 'session' }) },
        ])}/>}
    </>}
    {prompt.kind === 'question' && <>
      {direct && <Text style={s.caption}>点选即发送</Text>}
      {prompt.options?.map(option => <Button key={option} title={option} quiet={text !== option} disabled={disabled}
        onPress={() => {setText(option);if(direct)client.decide(request,{kind:'reply',text:option})}}/>)}
      <TextInput value={text} onChangeText={setText} style={s.input} placeholder="写下回答" multiline/>
      <Button title="发送回答" disabled={disabled || !text.trim()} onPress={() => client.decide(request, { kind: 'reply', text })}/>
    </>}
    {form && <>
      <Text style={s.caption}>{direct?'点选即发送':'选好后提交回答'}</Text>
      {form.fields.map(({ fieldId, type, label, required, options }) => {
        const set = (value: string | boolean) => setValues({ ...values, [fieldId]: value })
        return <View key={fieldId} style={{ gap: 8 }}>
          <Text style={s.text}>{label}{required ? ' *' : ''}</Text>
          {(type === 'boolean' ? [true, false] : options ?? []).map((o: string | boolean) =>
              <Button key={String(o)} title={typeof o === 'boolean' ? o ? '是' : '否' : o}
                disabled={disabled} quiet={values[fieldId] !== o} onPress={() => {
                  set(o)
                  if(direct)client.decide(request,{kind:'form',values:{[fieldId]:o}})
                }}/>)}
          {type === 'text' && <TextInput style={s.input} value={String(values[fieldId] ?? '')} onChangeText={set}/>}
        </View>
      })}
      {!direct && <Button title="提交回答" disabled={disabled || form.fields.some(f => f.required && !String(values[f.fieldId] ?? '').trim())}
        onPress={() => client.decide(request, { kind: 'form', values })}/>}
    </>}
    {(prompt.kind === 'approval' || prompt.kind === 'form') && <Button title="拒绝" danger disabled={disabled}
      onPress={() => client.decide(request, { kind: 'reject' })}/>}
    {disabled && <Text style={s.caption}>{client.busy(request) ? '等待电脑确认' : client.online ? '此设备为只读' : '离线 · 决定未送达'}</Text>}
  </View>
}
