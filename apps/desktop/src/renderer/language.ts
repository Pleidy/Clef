export function t(zh: string, en: string) {
  return globalThis.document?.documentElement.lang === 'en' ? en : zh
}
export const stateLabel = (state: string, zh: string) => t(zh, ({
  running: 'Running', waiting: 'Needs you', completed: 'Done', failed: 'Failed',
  review: 'Review', queued: 'Queued', stopped: 'Interrupted',
} as Record<string, string>)[state] ?? zh)
