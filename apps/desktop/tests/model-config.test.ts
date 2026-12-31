import { expect, test } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { Settings, TaskRoute } from '../src/ports'
import { modelSettings, updateModels } from '../src/main/model-config'
import { delegation } from '../src/renderer/delegation'
import { loadTaskModels, selectedModels, selectedRoute, destination } from '../src/renderer/bound-models'

function empty(): Settings { return {providerKeys:{},preventSleep:false,idleSleep:false} }
test('quoted profile applies to an explicit single dispatch only', () => {
  expect(delegation('派发codex 子会话 「编排」完成处理')).toEqual({provider:'codex',profile:'编排',count:1,jobs:['完成处理']})
  expect(delegation('派发codex 子会话 完成处理')).toEqual({provider:'codex',count:1,jobs:['完成处理']})
  for (const prompt of ['示例 派发codex 子会话 「编排」完成处理','派发codex 子会话 「编排','派发codex 子会话 「编排」完成「任务」','派发codex 子会话 「 」完成处理'])
    expect(delegation(prompt)).toBeUndefined()
})

test('native default and additional quick profiles stay separate and cannot shadow one another', () => {
  const data = empty()
  for(const [id,alias] of [['default','默认'],['worker','编排']])
    updateModels(data,{kind:'model',routeId:'codex',id,value:{id,alias,model:'model-'+id,effort:'high'}})
  expect(modelSettings(data).profiles.codex.map(p=>p.alias)).toEqual(['默认','编排'])
  expect(()=>updateModels(data,{kind:'model',routeId:'codex',id:'default'})).toThrow('default-required')
  expect(()=>updateModels(data,{kind:'model',routeId:'codex',id:'other',value:{id:'other',alias:'编 排'}})).toThrow('duplicate-profile')
})

test('runner allowlists are scoped to each service, and preserve references on refresh', async () => {
  const data=empty()
  const services=['a','b'].map(name=>({name,baseUrl:'https://'+name+'.invalid/v1',id:'svc-'+randomUUID(),protocol:'openai-responses' as const,models:['same','other']}))
  for (const value of services) updateModels(data,{kind:'service',value})
  const bindings=services.map(s=>({serviceId:s.id,models:['same']}))
  const runner={kind:'runner' as const,id:'my-relay',name:'my-relay',tool:'codex' as const,enabled:true,bindings}
  updateModels(data,runner)
  expect(()=>updateModels(data,{kind:'deleteService',id:services[0].id})).toThrow('model-in-use')
  const original=modelSettings(data).endpoints[0].bindings!
  expect(original[0].routeId).not.toBe(original[1].routeId)
  updateModels(data,{...runner,id:'another',name:'another',bindings:[{serviceId:services[0].id,models:['other']}]})
  updateModels(data,{kind:'model',routeId:'my-relay',id:'worker',value:{id:'worker',alias:'编排',model:'same',serviceId:services[1].id}})
  expect(()=>updateModels(data,{...runner,bindings:bindings.slice(0,1)})).toThrow('model-in-use')
  expect(()=>updateModels(data,{kind:'service',value:{...services[0],models:['other']}})).toThrow('model-in-use')
  updateModels(data,{kind:'service',value:{...services[0],models:['same','other','automatic']}})
  expect(modelSettings(data).endpoints[0].bindings).toEqual(original)
  expect(modelSettings(data).endpoints[1].bindings?.[0].models).toEqual(['other'])
  const route:TaskRoute={id:'my-relay',name:'my-relay',route:{kind:'proxy',protocol:'openai-responses',driver:'codex',transport:'app-server'},presets:[],
    groups:original.map((b,i)=>({...b,name:services[i].name}))}
  const options=selectedModels(route)!
  expect(options.map(o=>o.model)).toEqual(['same','same'])
  const catalog = await loadTaskModels(route, async id => [
    { id: 'same', label: 'shared', efforts: id === original[0].routeId ? ['轻度', '高'] : ['Low', 'XHigh'] },
    { id: 'hidden', label: 'hidden', efforts: ['extra'] },
  ])
  expect(catalog.map(m => [m.id, m.efforts])).toEqual([
    [options[0].id, ['轻度', '高']], [options[1].id, ['Low', 'XHigh']],
  ])
  expect(destination(route,{routeId:'my-relay',model:options[1].id})).toEqual({routeId:original[1].routeId,model:'same'})
  expect(selectedRoute([route],original[1].routeId)).toBe(route)
  expect(()=>destination(route,{routeId:'my-relay',model:'other'})).toThrow()
})

test('viewing a legacy provider leaves its key and settings intact', () => {
  const data=empty()
  data.providerKeys.old={service:'com.clef.provider',account:'fixture-account'}
  data.customProviders=[{id:'old',name:'old',protocol:'openai-responses',baseUrl:'https://old.invalid/v1',defaultModel:'one',
    modelProfiles:[{id:'custom',alias:'编排',model:'two'}]}]
  const before=structuredClone(data)
  const view=modelSettings(data)
  expect(data).toEqual(before)
  expect(view.services).toEqual([])
  expect(view.endpoints).toEqual([])
})

test('edits the existing Gemini proxy without creating a native profile', () => {
  const data = empty()
  data.customProviders = [{ id: 'gemini', name: 'Proxy', protocol: 'openai-chat', baseUrl: 'https://example.invalid' }]
  updateModels(data, { kind: 'model', routeId: 'gemini', id: 'default', value: { id: 'default', alias: 'Proxy' } })
  expect(data.customProviders[0].modelProfiles?.[0].alias).toBe('Proxy')
  expect(data.providers?.gemini).toBeUndefined()
})
