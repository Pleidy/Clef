import { expect, it } from 'vitest'
import { currentModel, effortLevels, modelProviders, modelSelection, providerDefault, selectModel } from '../src/models'
import { composerExecution } from '../src/permissions'
import { command } from '../src/tasks'

const levels = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']
const quick = { id: 'quick', label: 'Quick', efforts: levels, fast: true }
const slow = { id: 'normal', label: 'Normal', efforts: ['low', 'medium', 'high'] }
const plain = { routeId: 'codex', model: 'quick', effort: 'ultra', fast: true, permissionMode: 'ask' }
const route = { id: 'codex', name: 'Codex', defaultModel: 'quick', models: [slow, quick] }
const catalog = { projects: [], profiles: [
  { routeId: 'dsh' }, { routeId: 'custom', model: 'one' }, { routeId: 'claude' },
  { ...plain, profile: '编排' }, plain,
], routes: [route, { id: 'custom', name: 'my-relay' }] }

it('lists each provider once and uses the plain execution even if a preset comes first', () => {
  expect(modelProviders(catalog)).toEqual(['codex', 'claude', 'custom', 'dsh'])
  expect(providerDefault(catalog, 'codex')).toBe(plain)
  expect(providerDefault(catalog, 'custom')).toEqual({ routeId: 'custom', model: 'one' })
})

it('displays all reasoning levels verbatim and resolves a provider default after the catalog arrives', () => {
  expect(effortLevels(quick)).toEqual(['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'])
  const pending = { routeId: 'codex' }
  expect(modelSelection({ ...catalog, routes: [] }, pending).model).toBeUndefined()
  expect(modelSelection(catalog, pending)).toMatchObject({ model: quick, execution: { model: 'quick', effort: 'medium', fast: false } })
  expect(modelSelection(catalog, plain).execution).toEqual(plain)
})

it('keeps only compatible options when changing model and never enables fast mode implicitly', () => {
  const next = selectModel(plain, slow)
  expect(next).toEqual({ ...plain, model: 'normal', effort: 'medium', fast: false })
  expect(selectModel(next, quick)).toMatchObject({ effort: 'medium', fast: false })
  expect(selectModel(plain, { ...slow, efforts: [] }).effort).toBeUndefined()
  expect(selectModel(plain, { ...slow, efforts: ['low'] }).effort).toBe('low')
  expect(plain.fast).toBe(true)
})

it('distinguishes models with identical names across services and keeps the selected service on send', () => {
  const models = ['one', 'two'].map(serviceId => ({ ...slow, serviceId, label: 'Normal · ' + serviceId }))
  const bound = { ...route, models }
  const next = selectModel(plain, models[1])
  expect(currentModel(bound, next)).toBe(models[1])
  const draft = { text: '测试', execution: next, requestedPermission: 'ask' as const }
  const execution = composerExecution({ ...catalog, routes: [bound] }, draft)
  expect(command({ key: 'new:', id: 'm', draft: { ...draft, execution }, sent: false }).body)
    .toMatchObject({ kind: 'dispatch', execution: { serviceId: 'two', model: 'normal', permissionMode: 'ask', fast: false } })
})

it('preserves the current session and requested permission when switching models on the same provider', () => {
  const session = { session: 's', run: 'r', attempt: 'a', title: '测试', provider: 'codex', execution: plain, state: 'succeeded' }
  const draft = { text: '继续', execution: selectModel(plain, slow), override: true }
  const execution = composerExecution(catalog, draft, session)
  expect(command({ key: 's', attempt: 'a', id: 'next', draft: { ...draft, execution }, sent: false }).body)
    .toMatchObject({ kind: 'resume', sessionId: 's', execution: { model: 'normal', effort: 'medium', permissionMode: 'ask' } })
})

it('restores a missing bound default without replacing a draft choice or leaking it to another service', () => {
  const execution = { routeId: 'my-relay', model: 'same', serviceId: 'a' }
  const menu = { projects: [], profiles: [{ ...execution, effort: 'high' }], routes: [{ id: 'my-relay', name: 'my-relay',
    models: ['a', 'b'].map(serviceId => ({ id: 'same', label: serviceId, serviceId, efforts: ['medium', 'high', 'max'] })) }] }
  expect(composerExecution(menu, { text: '', execution })?.effort).toBe('high')
  expect(composerExecution(menu, { text: '', execution: { ...execution, effort: 'max' } })?.effort).toBe('max')
  expect(composerExecution(menu, { text: '', execution: { ...execution, serviceId: 'b' } })?.effort).toBeUndefined()
})

it('preserves persistent in drafts, current sessions and the wire command, including before discovery', () => {
  const saved = { ...plain, effort: 'persistent' }
  expect(modelSelection({ ...catalog, routes: [] }, saved).execution).toEqual(saved)
  expect(modelSelection(catalog, saved).execution).toEqual(saved)
  const draft = { text: '继续', execution: saved, override: true }
  expect(composerExecution(catalog, draft)?.effort).toBe('persistent')
  const session = { session: 's', run: 'r', attempt: 'a', title: '旧对话', provider: 'codex', execution: saved, state: 'succeeded' }
  expect(composerExecution(catalog, { text: '' }, session)?.effort).toBe('persistent')
  expect(command({ key: 's', attempt: 'a', id: 'next', draft, sent: false }).body)
    .toMatchObject({ kind: 'resume', execution: { effort: 'persistent' } })
  expect(selectModel(saved, slow).effort).toBe('medium')
  expect(selectModel(plain, { ...quick, efforts: ['persistent'] }).effort).toBe('persistent')
})

it('keeps the advertised language, spelling, case and order for every service', () => {
  const bilingual = { ...slow, efforts: ['轻度', '中', 'HIGH', 'Ultra', '自定义强度'] }
  expect(effortLevels(bilingual)).toEqual(['轻度', '中', 'HIGH', 'Ultra', '自定义强度'])
  for (const effort of bilingual.efforts) {
    const execution = selectModel({ ...plain, effort }, bilingual)
    expect(command({ key: 'new:', id: 'new', draft: { execution, text: '你好' }, sent: false }).body)
      .toMatchObject({ kind: 'dispatch', execution: { effort } })
  }
  expect(effortLevels({ ...quick, efforts: [] })).toEqual([])
})
