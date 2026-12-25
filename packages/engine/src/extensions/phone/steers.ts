import { normalizeQuestions, type PhoneSteer } from '@clef/contracts'
import { claude } from '@clef/providers'
import { frames } from '../../files/tools.ts'
import type { TurnData } from '../../session-features/state.ts'

export function answerMessages(turn: TurnData) {
  const parse = claude.createParser(turn)
  const breaks: number[] = []
  let answer = '', last: string | undefined, question: string | undefined
  function append(id: string, text: string) {
    if (last && last !== id && answer.length) breaks.push(answer.length)
    last = id
    answer += text
  }
  function observe(frame: any) {
    const item = frame?.params?.item
    const update = frame?.params?.update
    if (frame?.method === 'item/completed' && item?.type === 'agentMessage') {
      append(item.id, item.text)
      if (normalizeQuestions(item.questions).length) question = last
    } else if (frame?.type === 'assistant') {
      for (const event of parse(frame)) {
        if (event.type !== 'message.final' || event.kind !== 'text') continue
        append(event.messageId, event.text)
      }
    } else if (update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
      append(update.messageId ?? turn.turnId, update.content.text)
    }

    return { last, question, answer }
  }
  return { observe, get breaks() { return answer === turn.outcome?.summary && breaks.length ? breaks : undefined } }
}

export async function steers(directory: string, turn: TurnData, version: number) {
  const messages: PhoneSteer[] = (turn.steers ?? []).map(({ messageId, prompt }) => ({ messageId, prompt }))
  if (version < 29 || !messages.length) return JSON.stringify(messages)

  const pending = new Map(messages.map(m => [m.messageId, m]))
  const messagesInTurn = answerMessages(turn)
  let root: string | undefined
  const summary = turn.outcome?.summary
  for await (const frame of frames(directory, turn.turnId)) {
    const p = frame?.params
    if (frame?.method === 'turn/started') root ??= p.threadId
    if (frame?.parent_tool_use_id || root && p?.threadId && root !== p.threadId) continue
    const item = p?.item
    const update = p?.update
    const { last, question, answer } = messagesInTurn.observe(frame)

    // A Claude result acknowledges delivery after generation. Only a user
    // echo locates the input. Codex also acknowledges turn/steer by RPC id.
    const id = frame?.type === 'user' ? frame.uuid
      : item?.type === 'userMessage' ? item.clientUserMessageId ?? item.id
      : update?.sessionUpdate === 'user_message_chunk' ? update.messageId
      : frame?.result?.turnId ? frame.id : undefined
    const message = pending.get(id)
    if (!message) continue
    if (last) {
      message.afterMessageId = last
      if (question && question !== last) message.afterQuestionId = question
      // Codex may retain only final_answer, omitting earlier commentary.
      if (summary === undefined || summary.startsWith(answer)) message.offset = answer.length
    }
    pending.delete(id)
    if (!pending.size) break
  }
  return JSON.stringify(messages)
}
