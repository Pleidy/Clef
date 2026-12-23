import { startupHint } from '../ports'
export function t(zh: string, en: string) {
  return globalThis.document?.documentElement.lang === 'en' ? en : zh
}
export const stateLabel = (state: string, zh: string) => t(zh, ({
  running: 'Running', waiting: 'Needs you', completed: 'Done', failed: 'Failed',
  review: 'Review', queued: 'Queued', stopped: 'Interrupted',
} as Record<string, string>)[state] ?? zh)

export function explanation(raw: string) {
  return startupHint(raw, t)?.split('\n')[0] ?? (/^[a-z]+(?:[-_][a-z]+)+$/.test(raw) ? t('执行失败，请查看详情。','Execution failed. Review the details.') : raw)
}

export function summary(raw: string) {
  return explanation(raw).replace(/^```.*$|^\s*\|?[:| -]+\|\s*$/gm, '')
    .replace(/^\s*#{1,6}\s*/gm, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*|`/g, '').replace(/[|\s]+/g, ' ').trim()
}
