import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import type { SessionRow } from '../src/ports'
import Maintenance, { interruptedSessions } from '../src/renderer/settings-data'
import { SettingsRows } from '../src/renderer/setting-row'

function row(session:string, turnId:string, providerEndedAt:number) {
  return {session,turnId,providerEndedAt,title:session,projectId:'project'} as SessionRow
}

it('counts only the last interruption of a session, including across runs',()=>{
  const last=row('chat','last',2)
  const items=interruptedSessions([last,{...row('chat','old',1),reused:true}], [
    {sessionId:'chat',turnId:'old',reason:'review'},
    {sessionId:'chat',turnId:'last',reason:'history'},
  ])
  expect(items).toMatchObject([{row:last,reason:'history'}])
})

it('omits an interruption followed by another turn',()=>{
  expect(interruptedSessions([row('chat','continued',2)], [
    {sessionId:'chat',turnId:'old',reason:'review'},
  ])).toEqual([])
})

function render(interrupted:ReturnType<typeof interruptedSessions>,target?:string) {
  vi.stubGlobal('window',{clef:{}})
  vi.stubGlobal('__PRODUCT_VERSION__','1.0.0')
  try {
    return renderToStaticMarkup(createElement(SettingsRows, {
      route:{panel:'settings',settingsPage:'maintenance'},target,
      children:createElement(Maintenance,{interrupted,masters:new Map(),open:vi.fn()}),
    }))
  } finally { vi.unstubAllGlobals() }
}

it('hides the maintenance row when no sessions are interrupted',()=>{
  expect(render([])).not.toContain('data-setting="interrupted"')
})

it('exposes a search target beyond the eight most recent sessions',()=>{
  const rows=Array.from({length:9},(_,i)=>row('chat'+i,'turn/'+i,i))
  const items=interruptedSessions(rows,rows.map(({session,turnId})=>({sessionId:session,turnId,reason:'review'})))
  const field=items[8].field
  expect(render(items,'interrupted')).not.toContain('data-field="'+field+'"')
  const html=render(items,'interrupted/'+field)
  expect(html).toContain('aria-expanded="true"')
  expect(html).toContain('data-field="'+field+'"')
  expect(html).toMatch(/chat8.*chat0/)
})
