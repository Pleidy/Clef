import { Driver } from '@clef/contracts'
import { z } from 'zod'
import { supportsPermission } from '../provider-env/settings.ts'

const fields = { id: z.string(), title: z.string(), prompt: z.string() }
export const stepSchema = z.discriminatedUnion('actor', [
  z.strictObject({ ...fields, actor: z.literal('master') }),
  z.strictObject({
    ...fields, actor: z.literal('cli'), provider: Driver, mode: z.enum(['analysis', 'review', 'write']),
    modelProfile: z.string().optional(), model: z.string().optional(), effort: z.string().optional(), readOnly: z.boolean().default(false),
  }).superRefine((step, ctx) => {
    if (step.readOnly && !supportsPermission({}, { routeId: step.provider, permissionMode: 'read-only' })) {
      ctx.addIssue({ code: 'custom', message: step.provider + ' 不支持只读权限，请更换执行端或选择跟随配置' })
    }
  }),
])
export type WorkflowStep = z.infer<typeof stepSchema>

const id = z.string().regex(/^[a-z0-9-]{2,48}$/, '引用 ID 需为 2–48 位小写字母、数字或连字符')
export const workflowSchema = z.strictObject({
  id, name: z.string().trim().min(1, '请填写工作流名称').max(64, '工作流名称不能超过 64 个字符'),
  steps: z.array(stepSchema).min(1, '请至少添加一步').max(12, '最多添加 12 步'),
  builtin: z.boolean().optional(), updatedAt: z.number().optional(),
})
export type WorkflowPreset = z.infer<typeof workflowSchema>
export type WorkflowSummary = Pick<WorkflowPreset, 'id' | 'name' | 'builtin' | 'updatedAt'>

const review: WorkflowStep = { id: 'review', title: '只读审查', actor: 'cli', provider: 'codex', mode: 'review', readOnly:true,
  prompt: '只读审查本次改动，按位置、问题和修复建议列出阻塞问题。' }
const summary: WorkflowStep = { id: 'summary', title: '总结', actor: 'master', prompt: '汇总前面步骤的结果，说明结论和遗留问题。' }
export const builtins: WorkflowPreset[] = [
  { id: 'quick-review', name: '快速审查', builtin: true, steps: [review, summary] },
  { id: 'review-then-fix', name: '审查后修复', builtin: true, steps: [
    review,
    { id: 'audit', title: '审计', actor: 'master', prompt: '逐项核实审查发现，明确需要修复的问题和范围。' },
    { id: 'fix', title: '执行', actor: 'cli', provider: 'codex', mode: 'write', readOnly:false, prompt: '仅修复主会话确认的问题，验证改动并报告结果。' },
    summary,
  ] },
]

const editable = (key: string) => !builtins.some(item => item.id === key)
const lookup = { id: z.string().optional(), name: z.string().optional() }
export const controlSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list'), ...lookup }),
  z.strictObject({ op: z.literal('get'), ...lookup })
    .refine(call => call.id || call.name, '请指定工作流名称或引用 ID'),
  z.strictObject({ op: z.literal('save'), workflow: workflowSchema.refine(w => editable(w.id), '内置工作流不可覆盖，请复制后编辑') }),
  z.strictObject({ op: z.literal('delete'), id: id.refine(editable, '内置工作流不可删除') }),
  z.strictObject({ op: z.literal('subscribe') }),
])
