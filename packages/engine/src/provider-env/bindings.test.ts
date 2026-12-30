import { expect, test } from 'vitest'
import { normalizeProviderSettings } from '@clef/product'
import { mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { executionFor, launchOptions, type Settings } from './settings.ts'
import { adminSettings } from '../provider-admin/settings.ts'

test('ordinary desktop chat inherits access and model without activating a shortcut', () => {
  const settings: Settings = { providers: { codex: { modelProfiles: [
    { id: 'default', alias: '默认', model: 'one', permissionMode: 'ask', fast: true, effort: 'high',
      guardrails: { enabled: true, text: 'default rule' } },
    { id: 'custom', alias: '编排', model: 'two', effort: 'low' },
  ] } } }
  const input = { routeId: 'codex' }
  expect(executionFor(settings, input, false)).toMatchObject({
    model: 'one', permissionMode: 'ask', fast: true, effort: undefined, profile: undefined,
  })
  expect(executionFor(settings, { ...input, effort: 'medium' }, false)).toMatchObject({ effort: 'medium', profile: undefined })
  expect(executionFor(settings, { ...input, profile: 'default' }, false)).toMatchObject({ profile: 'default', effort: 'high' })
  expect(executionFor(settings, { ...input, profile: '编排' }, false)).toMatchObject({ profile: 'custom', model: 'two', effort: 'low' })
  expect(executionFor(settings, input)).toMatchObject({ profile: 'default', effort: 'high' })
})

test('an existing Gemini route keeps its custom endpoint on upgrade', () => {
  const config: Settings = { customProviders: [{ id: 'gemini', baseUrl: 'https://example.invalid',
    protocol: 'openai-chat', runMode: 'direct', defaultModel: 'custom' }] }
  expect(executionFor(config, { routeId: 'gemini' })).toMatchObject({ model: 'custom' })
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-gemini-route-'))
  const admin = adminSettings(dir.path)
  admin.save({ ...config, providers: { gemini: { enabled: false } } })
  expect(admin.enabled('gemini')).toBe(true)
  admin.configure('gemini', { network: { mode: 'direct' } })
  expect(admin.read().customProviders?.[0].network).toEqual({ mode: 'direct' })
  expect(admin.read().providers?.gemini).toEqual({ enabled: false })
})

test('overlapping model names use the chosen service, credential and isolated CLI state', () => {
  using dir=mkdtempDisposableSync(join(tmpdir(), 'clef-bindings-'))
  const services=['first','second'].map(id=>({id,baseUrl:'https://'+id+'.invalid/v1',protocol:'openai-responses' as const,models:['same','hidden']}))
  const settings:Settings={modelServices:services,customProviders:[{
    id:'my-relay',name:'my-relay',baseUrl:services[0].baseUrl,protocol:'openai-responses',driver:'codex',runMode:'proxy',
    bindings:services.map(s=>({serviceId:s.id,routeId:'my-relay--'+s.id,models:['same']})),
    modelProfiles:[{id:'default',alias:'默认',serviceId:'first',model:'same'},{id:'work',alias:'编排',serviceId:'second',model:'same',effort:'high'}]
  }]}
  writeFileSync(join(dir.path,'settings.json'),JSON.stringify(settings))
  const admin=adminSettings(dir.path)
  expect(executionFor(settings,{routeId:'my-relay'})).toMatchObject({routeId:'my-relay--first',profile:'default'})
  expect(executionFor(settings,{routeId:'my-relay',profile:'编排'})).toMatchObject({routeId:'my-relay--second',profile:'work',model:'same',effort:'high'})
  for (const s of services) {
    const routeId='my-relay--'+s.id
    const result=executionFor(settings,{routeId,model:'same'})
    if(typeof result==='string') throw new Error(result)
    expect(admin.keyId(result.routeId)).toBe(s.id)
    const {target,options}=launchOptions(dir.path,result,dir.path,undefined,'test-'+s.id)
    expect(target).toMatchObject({kind:'proxy',model:'same',baseUrl:s.baseUrl,apiKeyRef:'test-'+s.id})
    expect(options.stateDir).toBe(join(dir.path,'providers',routeId))
    expect(executionFor(settings,{routeId,model:'hidden'})).toBe('unknown-model-profile')
    expect(()=>launchOptions(dir.path,{routeId,model:'hidden'},dir.path,undefined,'key')).toThrow('unknown-model-profile')
  }
  expect(executionFor(settings,{routeId:'my-relay',profile:'unknown'})).toBe('unknown-model-profile')
})

test('separates saved Antigravity variants only and keeps explicit effort and permission choices', () => {
  const preset = { id: 'default', alias: '默认', model: 'gemini-4-neon-xhigh', permissionMode: 'full-access' as const }
  const config = { providers: { agy: { modelProfiles: [{ ...preset }] }, codex: { modelProfiles: [{ ...preset }] } } }
  expect(normalizeProviderSettings(config)).toBe(true)
  expect(normalizeProviderSettings(config)).toBe(false)
  expect(config.providers.codex.modelProfiles[0]).toEqual(preset)
  expect(executionFor(config, { routeId: 'agy' })).toMatchObject({ model: 'gemini-4-neon', effort: 'xhigh', permissionMode: 'full-access' })
  expect(executionFor(config, { routeId: 'agy', model: preset.model, effort: 'low', permissionMode: 'ask' }))
    .toMatchObject({ model: 'gemini-4-neon', effort: 'low', permissionMode: 'ask' })
})
