import { expect, it } from 'vitest'
import { approvalModes, composerExecution, permissionLabel } from '../src/permissions'
import { command, empty, ephemeralExecution, launchKey, persistentState, type Draft } from '../src/tasks'

const profiles = ['默认', '编排', '63A'].map((profile, i) => ({
  routeId: 'codex', profile, model: 'model-' + i, permissionMode: 'full-access',
}))
const catalog = { projects: [], profiles, routes: [{ id: 'codex', name: 'Codex' }] }
const session = { session: 's', attempt: 'a', run: 'r', title: '对话', provider: 'codex', state: 'succeeded', execution: profiles[0] }

it('offers the three desktop approvals in order and keeps restricted permissions out of the choices', () => {
  expect(approvalModes.map(mode => mode.label)).toEqual(['请求批准', '帮我批准', '完全访问权限'])
  expect(permissionLabel('read-only')).toBe('受限 · 仅可查看')
  expect(permissionLabel('plan')).toBe('受限 · 仅规划')
})

it.each(profiles)('uses full access for a new chat and keeps an explicitly chosen $profile', preset => {
  const execution = composerExecution(catalog, { text: '', execution: preset, selectedProfile: preset.profile })
  expect(composerExecution(catalog, { text: '' })?.permissionMode).toBe('full-access')
  expect(command({ id: 'new', key: 'new:p', draft: { text: '测试', execution }, sent: false }).body)
    .toMatchObject({ kind: 'dispatch', execution: { ...preset, permissionMode: 'full-access' } })
  expect(preset.permissionMode).toBe('full-access')
})

it('keeps explicit choices across model and preset changes and resets when starting another draft', () => {
  for (const { id } of approvalModes) {
    for (const execution of profiles) {
      const draft = { text: '', execution, selectedProfile: execution.profile, requestedPermission: id }
      expect(composerExecution(catalog, draft)?.permissionMode).toBe(id)
      expect(composerExecution(catalog, { text: '', execution: composerExecution(catalog, draft) })?.permissionMode).toBe('full-access')
    }
  }
})

it('preserves the existing session permission unless the user requests a change', () => {
  for (const mode of ['ask', 'assisted', 'full-access', 'plan', 'read-only']) {
    const current = { ...session, execution: { ...session.execution, permissionMode: mode } }
    expect(composerExecution(catalog, { text: '' }, current)?.permissionMode).toBe(mode)
    const draft: Draft = { text: '继续', override: true, execution: profiles[2] }
    expect(composerExecution(catalog, draft, current)?.permissionMode).toBe(mode)
  }
  const draft: Draft = { text: '继续', override: true, execution: profiles[1], requestedPermission: 'assisted' }
  draft.execution = composerExecution(catalog, draft, session)
  expect(command({ id: 'next', key: 's', attempt: 'a', draft, sent: false }).body).toMatchObject({
    kind: 'resume', sessionId: 's', requestedPermission: 'assisted', execution: { permissionMode: 'assisted', profile: '编排' },
  })
})

it.each(['codex', 'claude', 'agy', 'pi', 'opencode', 'dsh', 'my-relay', 'direct', 'exec'])(
  'offers the same three choices on %s with full access as the default', routeId => {
    const preset = { routeId, permissionMode: 'full-access', ...(routeId === 'exec' && { transport: 'exec' as const }) }
    const driver = routeId === 'my-relay' ? 'codex' : routeId === 'direct' ? undefined : routeId
    const catalog = { projects: [], profiles: [preset], routes: [{ id: routeId, name: routeId, driver }] }
    expect(composerExecution(catalog, { text: '' })?.permissionMode).toBe('full-access')
    for (const { id } of approvalModes) {
      const execution = composerExecution(catalog, { text: '', execution: preset, requestedPermission: id })
      expect(execution?.permissionMode).toBe(id)
    }
  })

it('opens ordinary chats without cached instructions and distinguishes identically named bound models', () => {
  const plain = { routeId: 'my-relay', serviceId: 'one', model: 'same' }
  const named = { ...plain, profile: '默认', permissionMode: 'ask', effort: 'high' }
  const menu = { projects: [], profiles: [plain, named], routes: [{ id: 'my-relay', name: 'my-relay',
    models: ['one', 'two'].map(serviceId => ({ id: 'same', label: serviceId, serviceId, efforts: [] })) }] }
  expect(composerExecution(menu, { text: '' })).toEqual({ ...plain, permissionMode: 'full-access' })
  expect(composerExecution(menu, { text: '', execution: named })).toEqual({ ...plain, permissionMode: 'full-access' })
  expect(composerExecution(menu, { text: '', execution: named, selectedProfile: '默认' })).toEqual(named)
  expect(composerExecution(menu, { text: '', execution: { ...plain, serviceId: 'two' } })?.serviceId).toBe('two')
  expect(composerExecution(menu, { text: '', execution: { ...plain, serviceId: 'missing' } })?.serviceId).toBe('one')
})

it.each(['ask', 'assisted'] as const)('keeps a pending model and explicit %s across catalog refresh', requestedPermission => {
  const loading = { ...catalog, profiles: [{ routeId: 'codex', model: 'ordinary', permissionMode: 'full-access' }] }
  const execution = { routeId: 'codex', model: 'picked', effort: 'High', permissionMode: requestedPermission }
  const draft = { text: '测试', execution, requestedPermission }
  expect(composerExecution(loading, draft)).toEqual(execution)
  expect(composerExecution({ ...loading, routes: [{ ...loading.routes[0], models: [] }] }, draft))
    .toMatchObject({ model: 'ordinary', permissionMode: requestedPermission })
  expect(composerExecution(loading, { text: '' })?.permissionMode).toBe('full-access')
})

it('restores separate launch models while keeping temporary Chat and Task drafts distinct', () => {
  const temporary = 'clef:temporary'
  expect(launchKey(temporary, true)).toBe('chat:clef:temporary')
  expect(launchKey(temporary, false)).toBe(launchKey(temporary))
  expect(launchKey(temporary, true)).not.toBe(launchKey(temporary, false))
  const local = empty()
  local.lastModel = {
    ephemeral: { execution: { ...profiles[0], effort: 'low' }, selectedProfile: profiles[0].profile },
    chat: { execution: { ...profiles[1], fast: true }, selectedProfile: profiles[1].profile, requestedPermission: 'ask' },
    task: { execution: { ...profiles[2], effort: 'high' }, selectedProfile: profiles[2].profile, requestedPermission: 'assisted' },
  }
  const saved = persistentState(local).lastModel!
  const draft = { text: '' }
  const temp = composerExecution(catalog, draft, undefined, saved.ephemeral)!
  expect(ephemeralExecution(temp, saved.ephemeral?.requestedPermission))
    .toMatchObject({ model: 'model-0', effort: 'low', permissionMode: 'read-only' })
  expect(composerExecution(catalog, draft, undefined, saved.chat))
    .toMatchObject({ model: 'model-1', fast: true, permissionMode: 'ask' })
  expect(composerExecution(catalog, draft, undefined, saved.task))
    .toMatchObject({ model: 'model-2', effort: 'high', permissionMode: 'assisted' })
  expect(composerExecution(catalog, { ...draft, ...saved.task }, undefined, saved.chat)?.model).toBe('model-2')
  expect(composerExecution(catalog, draft, session, saved.chat)).toEqual(session.execution)
  expect(composerExecution(catalog, draft, undefined, { execution: { routeId: 'removed' } })?.model).toBe('model-0')
})
