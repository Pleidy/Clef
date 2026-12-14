import type { ReactNode } from 'react'
import './ui.css'

export interface Appearance {
  locale?: 'zh-CN' | 'en'
  theme?: 'light' | 'dark'
}

export function appLocale() {
  return globalThis.document?.documentElement.lang === 'en' ? 'en' : 'zh-CN'
}

export function labels(locale: Appearance['locale']) {
  return (zh: string, en: string) => (locale ?? appLocale()) === 'en' ? en : zh
}

export function duration(ms: number) {
  const s = Math.floor(ms / 1000)
  if (ms < 1000) return `${ms} ms`
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} m ${s % 60} s`
}

export function Surface({ theme, locale, className, children }: Appearance & { className: string; children: ReactNode }) {
  return <div className={'du ' + className} lang={locale ?? appLocale()} data-theme={theme}>{children}</div>
}
