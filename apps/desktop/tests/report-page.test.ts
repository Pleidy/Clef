import * as React from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {expect,it,vi} from 'vitest'
import {defaultRules,defaults,limits,preset,type ReportState} from '../src/report'
import {copyReportText,ReportView} from '../src/renderer/report-page'

const deviceId='77777777-1111-4222-8333-444444444444'

function render(retentionDays:number,all=true,lang='zh-CN',overrides:Partial<ReportState>={}){
  const state:ReportState={enabled:true,status:'active',speed:128,username:'racer-7k3m9q',network:false,all,sections:defaults,
    service:{name:'Local',origin:preset,api:'http://127.0.0.1',terms:'',privacy:'',sections:defaults,username:defaultRules,limits,retentionDays},...overrides}
  vi.stubGlobal('document',{documentElement:{lang}})
  try{return renderToStaticMarkup(React.createElement(ReportView,{s:state,set:vi.fn(),open:vi.fn()}))}
  finally{vi.unstubAllGlobals()}
}
it('shows the full device ID and copy button without a fingerprint, except during consent or when off',()=>{
  const zh=render(0,true,'zh-CN',{deviceId,problem:'key',status:'attention'})
  expect(zh).toContain('设备 ID')
  expect(zh).toContain('<code>'+deviceId+'</code>')
  expect(zh).toContain('复制</button>')
  const en=render(0,true,'en',{deviceId,status:'paused'})
  expect(en).toContain('Device ID')
  expect(en).toContain('Copy</button>')
  expect(render(0,true,'en',{deviceId,confirming:true})).not.toContain(deviceId)
  expect(render(0,true,'en',{deviceId,enabled:false,status:'off'})).not.toContain(deviceId)
  expect(render(0)).not.toContain('设备 ID')
})
it('copies only the complete device ID and reports success only after a clipboard write',async()=>{
  const writeText=vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'))
  vi.stubGlobal('navigator',{clipboard:{writeText}})
  try{
    expect(await copyReportText(deviceId)).toBe(true)
    expect(writeText).toHaveBeenCalledWith(deviceId)
    expect(await copyReportText(deviceId)).toBe(false)
  }finally{vi.unstubAllGlobals()}
})
it('zero retention says individual reports are not retained in both languages',()=>{
  expect(render(0)).toContain('不保留单条上报')
  expect(render(0,true,'en')).toContain('Individual reports are not retained')
  expect(render(7)).toContain('单条上报保留 7 天')
})
it('shared data explains zero usage and links to settings only when statistics are off',()=>{
  expect(render(0,false)).toContain('用量为 0，速度仍会上报')
  expect(render(0,false)).toContain('前往「用量与额度」设置')
  expect(render(0)).not.toContain('用量为 0')
  expect(render(0,false,'en')).toContain('Speed is still reported')
})
