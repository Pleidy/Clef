import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, expect, it, vi } from 'vitest'
import type { ModelSettings, Settings, SettingsPage } from '../src/ports'
import { modelSettings, updateModels } from '../src/main/model-config'
import { SettingsRows } from '../src/renderer/setting-row'

vi.stubGlobal('window',{clef:{}})
afterAll(()=>{vi.unstubAllGlobals()})
const onboarding=await import('../src/renderer/onboarding')
const {default:Preferences,SettingsLocation}=await import('../src/renderer/settings')
const {Providers}=await import('../src/renderer/providers')
const {Services}=await import('../src/renderer/services')

function settings(settingsPage?:SettingsPage) {
  return renderToStaticMarkup(createElement(Preferences,{route:{panel:'settings',settingsPage},
    records:[],masters:new Map(),visible:true,open:vi.fn(),languageChanged:vi.fn()}))
}

it('opens Providers first and lists six settings pages in order',()=>{
  const html=settings()
  expect(html).toContain('data-page="providers"')
  const nav=html.split('<nav')[1].split('</div>')[0]
  expect([...nav.matchAll(/<span>([^<]+)<\/span>/g)].map(m=>m[1])).toEqual(['执行端','模型服务','项目','集成','通用','维护'])
})

it('opens the models route and breadcrumb without activating provider detection',()=>{
  const useProviders=vi.spyOn(onboarding,'useProviders')
  expect(settings('models')).toContain('data-page="models"')
  expect(useProviders).toHaveBeenCalledWith(false)
  useProviders.mockRestore()
  const location=renderToStaticMarkup(createElement(SettingsLocation,{route:{panel:'settings',settingsPage:'models'},open:vi.fn()}))
  expect(location).toContain('<b>模型服务</b>')
})

const service={id:'svc-'+crypto.randomUUID(),name:'Example',protocol:'openai-responses' as const,baseUrl:'https://example.invalid',models:['one']}
function configured() {
  const data:Settings={providerKeys:{},preventSleep:false,idleSleep:false}
  updateModels(data,{kind:'service',value:{...service}})
  updateModels(data,{kind:'runner',id:'custom',name:'Custom',tool:'codex',enabled:true,bindings:[{serviceId:service.id,models:['one']}]})
  return data
}
function render(models:ModelSettings,target?:string) {
  const providers={
    list:{providers:[{driver:'codex',methods:['npm']},{driver:'pi',methods:['npm']}],routes:[]},
    health:{codex:{installed:true},pi:{installed:false}},
  } as unknown as ReturnType<typeof onboarding.useProviders>
  return renderToStaticMarkup(createElement(SettingsRows,{route:{panel:'settings'},target,
    children:createElement(Providers,{models,providers,visible:true,open:vi.fn(),save:vi.fn()})}))
}

it('groups installed and missing CLIs above custom providers and history',()=>{
  const html=render(modelSettings(configured()))
  expect([...html.matchAll(/data-setting="([^"]+)"/g)].map(m=>m[1])).toEqual(['codex','missing','custom','history'])
  expect(html).toMatch(/本机执行端.*Codex.*1 个未安装.*自定义执行端.*Custom.*原生历史/)
})

it('opens the creation form first in the custom card',()=>{
  expect(render(modelSettings(configured()),'new-provider')).toMatch(/自定义执行端.*class="setting-box provider-list"><div data-setting="new-provider".*执行端名称.*data-setting="custom"/)
})

it('keeps the add actions and descriptions for both empty cards',()=>{
  const data={profiles:{},endpoints:[],services:[]}
  expect(render(data)).toMatch(/新增执行端.*选一个本机执行端，搭配模型服务使用/)
  expect(renderToStaticMarkup(createElement(Services,{data,save:vi.fn()}))).toMatch(/添加服务.*添加模型服务，供自定义执行端使用/)
})

it('renders the saved service name and updated model count on the bound provider',()=>{
  const data=configured()
  expect(render(modelSettings(data),'custom')).toContain('已选 1 / 1')
  updateModels(data,{kind:'service',value:{...service,name:'Renamed',models:['one','two']}})
  const html=render(modelSettings(data),'custom')
  expect(html).toContain('Codex · Renamed')
  expect(html).toContain('已选 1 / 2')
  expect(html).not.toContain('Example')
})
