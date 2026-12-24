import type { Decision as PublicDecision } from '@clef/contracts'
import type { Request, Response } from '@clef/orchestrator'
import type { DecisionRequest, JsonObject, Question } from '@clef/providers'

type Field = Extract<PublicDecision['prompt'], { kind: 'form' }>['fields'][number]

function fields(schema: JsonObject): Field[] {
  const required = schema.required as string[] | undefined
  return Object.entries((schema.properties ?? {}) as Record<string, JsonObject>).map(([fieldId, spec]) => ({
    fieldId, label: String(spec.title ?? fieldId), required: !!required?.includes(fieldId),
    type: spec.type === 'boolean' ? 'boolean' : spec.enum ? 'choice' : 'text',
    ...(spec.enum && { options: spec.enum as string[] }),
  }))
}

export function providerRequest(event: DecisionRequest, host: string, businessTurnId: string): Request {
  const { requestId: id, attemptId, revision, sessionId, turnId } = event
  const key = { ...(event.stepId && { stepId: event.stepId }), requestId: businessTurnId + '/' + JSON.stringify(id), attemptId, revision,
    provider: { id, host, sessionId, turnId, ...('method' in event && { method: event.method }) } }
  if (event.kind === 'approval') {
    const prompt = JSON.stringify({ tool: event.tool, input: event.input })
    return { ...key, kind: 'approval', prompt, detail: { kind: 'approval', text: prompt, sessionApproval:
      Array.isArray(event.input.options) && event.input.options.some(o => o && typeof o === 'object' &&
        'kind' in o && o.kind === 'allow_always') } }
  }
  if (event.kind === 'form') {
    const detail = { kind: 'form' as const, text: event.message, fields: fields(event.schema) }
    return { ...key, kind: 'form', prompt: JSON.stringify(detail), detail }
  }
  const prompt = JSON.stringify(event.questions)
  const [first] = event.questions
  if (event.questions.length === 1) {
    return { ...key, kind: 'question', prompt,
      detail: { kind: 'question', text: first.question, options: first.options?.map(o => o.label) } }
  }
  return { ...key, kind: 'form', prompt, detail: {
    kind: 'form', text: prompt, fields: event.questions.map(q => ({
      fieldId: q.id, label: q.question, type: 'text', required: true,
    })),
  } }
}

// Provider IDs retain their original JSON type (including numeric zero).
export function responseFrame(isCodex: boolean, request: Request, choice: Response) {
  const id = request.provider!.id
  const payload = JSON.parse(request.prompt)
  const allowed = choice.kind !== 'reject'
  const questions: Question[] | undefined = Array.isArray(payload) ? payload : undefined
  const answers = choice.kind === 'answer' ? { [questions![0].id]: choice.text }
    : choice.kind === 'form' ? choice.values : {}
  if (!isCodex) {
    const updatedInput = questions
      ? { questions: questions.map(({ question, options, header, multiSelect }) =>
        ({ question, options, header, multiSelect })), answers }
      : payload.input
    return { type: 'control_response', response: { subtype: 'success', request_id: id,
      response: allowed ? { behavior: 'allow', updatedInput } : { behavior: 'deny', message: choice.reason ?? '拒绝' } } }
  }
  if (questions) {
    return { id, result: { answers: Object.fromEntries(Object.entries(answers).map(([key, value]) =>
      [key, { answers: [value] }])) } }
  }
  if (payload.tool === 'permissions') {
    return { id, result: { permissions: allowed ? payload.input : {}, scope: 'turn' } }
  }
  if (payload.tool === 'commandExecution' || payload.tool === 'fileChange') {
    return { id, result: { decision: allowed ? 'accept' : 'decline' } }
  }
  return { id, result: { action: allowed ? 'accept' : 'decline', content: allowed ? answers : null } }
}
