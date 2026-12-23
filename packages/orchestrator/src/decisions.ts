import { isDeepStrictEqual } from 'node:util'
import type { MergePreview } from '@clef/contracts'
import type { Request, Response } from './ports.ts'

export function validResponse(request: Request, answer: Response): boolean {
  const { detail } = request
  switch (request.kind) {
    case 'approval':
      if (detail?.kind === 'approval' && detail.conflicts?.length) {
        return answer.kind === 'reject' || (answer.kind === 'approve' && answer.scope === 'once' && !!answer.conflict)
      }
      return answer.kind === 'reject' || (answer.kind === 'approve' && !answer.conflict &&
        (answer.scope !== 'session' || (detail?.kind === 'approval' && detail.sessionApproval)))
    case 'question':
      return answer.kind === 'answer' && answer.text.length > 0
    case 'form':
      if (answer.kind === 'reject') return true
      if (detail?.kind !== 'form' || answer.kind !== 'form') return false
      return Object.keys(answer.values).every(key => detail.fields.some(field => field.fieldId === key))
        && detail.fields.every(field => {
          const value = answer.values[field.fieldId]
          if (value === undefined) return !field.required
          return field.type === 'boolean' ? typeof value === 'boolean' : typeof value === 'string'
            && (field.type !== 'choice' || !!field.options?.includes(value))
        })
    case 'worktree':
      return detail?.kind === 'worktree' && (answer.kind === 'merge' || answer.kind === 'discard')
        && isDeepStrictEqual(answer.preview, detail.preview)
  }
}

export function mergeRequest(attemptId: string, preview: MergePreview, revision: number, skipped?: string[]): Request {
  const text = '合并或放弃工作树变更'
  return {
    requestId: 'worktree/' + preview.artifactId, attemptId, revision, kind: 'worktree',
    prompt: skipped?.length ? '以下文件可能包含密钥，已跳过。如有需要，请自行提交。\n' + skipped.join('\n') : JSON.stringify({ text, preview }),
    detail: { kind: 'worktree', text, preview },
  }
}
