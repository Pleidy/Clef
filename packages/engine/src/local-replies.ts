// The last strict local clients speak v31. Paths cross array elements implicitly.
export const localFields = [
  { message: 'provider.admin.result', field: 'result.positions', since: 32 },
  { message: 'provider.admin.result', field: 'result.messages.plan', since: 32 },
  { message: 'provider.admin.result', field: 'result.updates.detail.messages.plan', since: 32 },
  { message: 'Decision', field: 'stepId', since: 31 },
]

function omit(value: unknown, path: string[]) {
  if (Array.isArray(value)) {
    for (const item of value) omit(item, path)
  } else if (value && typeof value === 'object') {
    if (path.length === 1) Reflect.deleteProperty(value, path[0])
    else omit(Reflect.get(value, path[0]), path.slice(1))
  }
}

export function localReply<T>(message: string, value: T, version?: number): T {
  if (version === undefined || version >= 32) return value
  let reply = value
  for (const rule of localFields) {
    if (rule.message !== message || version >= rule.since) continue
    if (reply === value) reply = structuredClone(value)
    omit(reply, rule.field.split('.'))
  }
  return reply
}
