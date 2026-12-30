import { blockingDecision, notedTurn, reminderId } from '@clef/contracts'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, Notification } from 'electron'
import type { LocalEngine } from '@clef/client-runtime/local'
import type { Answer, DesktopNotice, QuickNotice } from '@clef/contracts'
import { localHost } from '@clef/wire'
import { noticeRoute, quickKey, quickRoute, requestText, startupHint, type Route, type SessionRow, type SettingsStore } from '../ports'
import { collectNeeds } from '../needs'
import { consumerId } from './link'

export function notificationCenter(directory: string, store: SettingsStore, engine: LocalEngine,
  navigate: (route: Route) => void, publish: (items: DesktopNotice[], quickItems: QuickNotice[], needsYou: number) => void, t: (zh: string, en: string) => string,
  subtitle: (delivery: DesktopNotice['delivery']) => string, viewing: (session: string) => boolean,
  current?: (item: DesktopNotice) => SessionRow | undefined,
  blocksQueue: (row: SessionRow) => boolean = () => false) {
  const file = join(directory, 'notification-cursor')
  const visible = new Map<string, Notification>()
  // The inbox and the overview are delivered independently. Keep a failure until
  // the overview has confirmed which turn actually stopped.
  const unconfirmed = new Map<string,string>()
  const sending = new Set<string>()
  let items: DesktopNotice[] = []
  const seenQuick = new Set<string>()
  const shownQuick = new Map<string, Notification>()
  let quickItems: QuickNotice[] = []
  const quickList = () => quickItems.filter(q => !noted.includes(quickKey(q.id)))
  let noted: string[] = []
  const active = (item: DesktopNotice) => item.decision ? !noted.includes(reminderId(item.decision))
    : item.delivery.payload.kind !== 'failed' || !notedTurn(item.turnId, noted)
  let closed = false
  let tail = Promise.resolve()
  // Retain every delivery for history. Only a live request or a terminal interruption
  // of the current task warrants an OS notification.
  function needsNotification(item: DesktopNotice) {
    if (item.decision) return blockingDecision(item.decision, current?.(item)?.state)
    const { payload } = item.delivery
    if (payload.kind !== 'failed' && payload.kind !== 'escalation') return false
    const row = current?.(item)
    if (!row) return current ? undefined : true
    if (row.reused || row.origin === 'provider' || row.turnId !== item.turnId || notedTurn(item.turnId, noted)) return false
    if (items.some(other => other.turnId === item.turnId && other.decision && blockingDecision(other.decision, row.state))) return false
    if (['running','starting','responding','waiting','queued'].includes(row.state)) return undefined
    return (row.state === 'failed' || row.state === 'unknown') &&
      (!row.parentSessionId || row.run.startsWith('clef-external/') || blocksQueue(row))
  }
  const find = (id: string) => items.find(item => active(item) && item.delivery.resultId === id)

  async function answer(resultId: string, answer: Answer) {
    const item = find(resultId)
    if (!item || !('decision' in item.delivery.payload) || sending.has(resultId)) return t('已处理或已失效', 'Already handled or expired')
    sending.add(resultId)
    try {
      const { result } = await engine.request({ type: 'command', operationId: randomUUID(),
        body: { kind: 'answer', decision: item.delivery.payload.decision, sessionId: item.delivery.sessionId, answer } })
      if (result.status === 'alreadyDecided') return t('已由 ' + result.result.actorId + ' 处理', 'Handled by ' + result.result.actorId)
      if (result.status !== 'accepted') throw new Error('答复未送达')
      return t('引擎已接收答复', 'Response received')
    } finally { sending.delete(resultId) }
  }

  async function markRead(resultId: string) {
    const item = find(resultId)
    if (!item || item.decision) return
    await engine.acknowledge(consumerId, resultId, { stream: 'inbox', host: localHost, generation: 1, seq: item.delivery.seq },
      new AbortController().signal)
    display(items.filter(row => row.delivery.resultId !== resultId))
  }

  function refresh() {
    if (closed) return
    for (const [session, id] of unconfirmed) {
      const item=find(id)
      const needed=item && needsNotification(item)
      if (item && needed===undefined) continue
      unconfirmed.delete(session)
      if (item && needed && !viewing(session)) show(item)
    }
    for (const [id, notification] of visible) {
      const item = find(id)
      if (item && needsNotification(item)) continue
      notification.close()
      visible.delete(id)
    }
  }

  function display(next: DesktopNotice[]) {
    items = next
    next = items.filter(active)
    refresh()
    const activeQuick = quickList()
    for (const id of seenQuick) if (!activeQuick.some(q => q.id === id)) seenQuick.delete(id)
    for (const [id, notification] of shownQuick) {
      if (activeQuick.some(q => q.id === id)) continue
      notification.close()
      shownQuick.delete(id)
    }
    const { count } = collectNeeds(next, activeQuick)
    app.dock?.setBadge(count ? String(count) : '')
    publish(next, activeQuick, count)
  }

  function show(item: DesktopNotice) {
    const { delivery, decision, title } = item
    const { resultId, payload } = delivery
    const approval = decision?.prompt.kind === 'approval'
    const conflict = decision?.prompt.kind === 'approval' && decision.prompt.conflicts?.[0]
    const question = decision?.prompt.kind === 'question'
    const merge = decision?.prompt.kind === 'worktree' && decision.prompt.preview
    const heading = merge ? t('待合并', 'Pending merge') : decision ? t('需要你', 'Needs you') :
      payload.kind === 'failed' ? t('执行失败', 'Failed') : payload.kind === 'completed' ? t('已完成', 'Done') : t('需要关注', 'Needs attention')
    const notification = new Notification({
      id: resultId, groupId: heading, title: heading + ' · ' + title, subtitle: subtitle(delivery),
      body: conflict ? conflict.path + t(' 存在写入冲突，请在 Clef 内处理。', ' has a write conflict. Open Clef to review.') : merge ? merge.branch + ' → ' + merge.targetBranch : approval ? requestText(decision) :
        payload.kind === 'failed' ? startupHint(delivery.summary, t) ?? delivery.summary : decision?.prompt.text ?? delivery.summary,
      hasReply: question, replyPlaceholder: t('输入回答', 'Enter a reply'),
      actions: approval && !conflict ? [{ type: 'button', text: t('拒绝', 'Deny') }, { type: 'button', text: t('允许一次', 'Allow once') }] : [],
    })
    const open = () => navigate(noticeRoute(item))
    notification.on('click', () => { open(); void markRead(resultId).catch(() => {}) })
    const submit = (value: Answer) => { void answer(resultId, value).catch(open) }
    if (approval) notification.on('action', event => {
      if (event.actionIndex === 0) submit({ kind: 'reject' })
      if (event.actionIndex === 1) submit({ kind: 'approve', scope: 'once' })
    })
    if (question) notification.on('reply', event => {
      if (event.reply.trim()) submit({ kind: 'reply', text: event.reply })
    })
    visible.set(resultId, notification)
    notification.show()
  }

  return {
    setNoted(keys: string[]) { noted = keys; display(items) },
    answer, markRead, refresh, list: () => items.filter(active),
    quickList,
    receive(next: DesktopNotice[], quickReplies: QuickNotice[] = []) {
      quickItems = quickReplies
      display(next)
      tail = tail.then(async () => {
        const watermark = Number(await readFile(file, 'utf8').catch(error => {
          if (error.code !== 'ENOENT') throw error
          return 0
        }))
        const { muted = [] } = await store.read()
        for (const q of quickList()) {
          if (closed || shownQuick.has(q.id) || seenQuick.has(q.id) || muted.includes(q.project) || !Notification.isSupported()) continue
          if (viewing(q.sessionId)) { seenQuick.add(q.id); continue }
          const notification = new Notification({
            id: quickKey(q.id), title: t('需要你', 'Needs you') + ' · ' + q.title,
            body: q.heading ? q.heading + ' · ' + q.body : q.body,
          })
          notification.on('click', () => navigate(quickRoute(q)))
          shownQuick.set(q.id, notification)
          notification.show()
        }
        let end = watermark
        for (const item of next) {
          const { resultId, seq, sessionId } = item.delivery
          if (seq <= watermark || closed) continue
          end = Math.max(end, seq)
          const live = find(resultId)
          if (sessionId) unconfirmed.delete(sessionId)
          if (!live || (sessionId && viewing(sessionId)) || muted.includes(live.project) || !Notification.isSupported()) continue
          const needed = needsNotification(live)
          if (needed) show(live)
          else if (sessionId && needed===undefined) unconfirmed.set(sessionId,resultId)
        }
        if (end > watermark) await writeFile(file, String(end), { mode: 0o600 })
      }).catch(() => console.warn('无法更新系统通知'))
    },
    close() {
      closed = true
      for (const notification of visible.values()) notification.close()
      visible.clear()
      unconfirmed.clear()
      for (const notification of shownQuick.values()) notification.close()
      shownQuick.clear()
      app.dock?.setBadge('')
    },
  }
}
