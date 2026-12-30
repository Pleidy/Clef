import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProcessRegistry } from '@clef/host/ownership'
import { expect, it, vi } from 'vitest'
import { openLedger } from '../ledger.ts'

it('rejects unsupported permissions before creating a session', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-permission-'))
  const ledger = await openLedger(dir.path)
  try {
    for (const routeId of ['codex', 'dsh', 'pi', 'agy', 'gemini']) {
      const result = await ledger.serial(() => ledger.command({ type:'command', operationId:routeId, body:{
        kind:'dispatch', runId:'r', taskId:routeId, prompt:'review', execution:{routeId, permissionMode:routeId === 'gemini' ? 'read-only' : 'plan'}
      } }))
      expect(result).toMatchObject({ result:{status:'rejected', reason:'permission-unsupported'} })
    }
    expect(ledger.desktopState().sessions).toEqual({})
  } finally { await ledger.close() }
})

it('dispatches a named proxy over ACP, a single exec with EOF and a direct conversation with history', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'c4-route-'))
  const file = (name: string) => join(dir.path, name)
  const key = randomBytes(24).toString('hex')
  const seen: string[][] = []
  await using api = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const { messages, model } = JSON.parse(body)
    seen.push(messages.map((m: { content: string }) => m.content))
    if (req.headers.authorization !== 'Bearer ' + key || model !== 'selected') res.writeHead(401)
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'direct' } }], usage: { prompt_tokens: 2, completion_tokens: 1 } }))
  })
  api.listen(0, '127.0.0.1')
  await once(api, 'listening')
  const endpoint = { protocol: 'openai-chat', baseUrl: 'http://127.0.0.1:' + (api.address() as AddressInfo).port,
    modelProfiles: [{ id: 'fast', alias: 'F', model: 'selected' }], network: { mode: 'direct' } }
  writeFileSync(file('settings.json'), JSON.stringify({ providerPaths: { opencode: file('opencode') },
    customProviders: [{ ...endpoint, id: 'proxy', name: 'Proxy', defaultDriver: 'opencode' },
      { ...endpoint, id: 'api', runMode: 'direct' }] }))
  writeFileSync(file('opencode'), `#!${process.execPath}
const send = value => console.log(JSON.stringify(value))
if (process.argv[2] === '--version') { console.log('2.0.0'); process.exit(0) }
if (!JSON.parse(process.env.OPENCODE_CONFIG_CONTENT).providers) process.exit(1)
require('node:fs').appendFileSync(${JSON.stringify(file('pids'))}, process.pid + ' ' + process.ppid + ' ')
if (!process.env.CLEF_PROVIDER_API_KEY || !process.env.OPENCODE_CONFIG_CONTENT.includes('selected')) process.exit(1)
if (process.argv[2] === 'run') {
  if (require('node:fs').readFileSync(0, 'utf8') !== 'first') process.exit(2)
  send({ type: 'text', sessionID: 'thread', part: { text: 'exec' } })
  send({ type: 'step_finish', part: { reason: 'stop' } })
} else require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, error } = JSON.parse(line)
  if (method === 'initialize') send({ id, result: { protocolVersion: 1, agentInfo: { version: '1' }, agentCapabilities: {} } })
  if (method === 'session/new') send({ id, result: { sessionId: 'thread', models: { currentModelId: 'clef-proxy/selected' } } })
  if (method === 'session/prompt') {
    global.promptId = id
    return send({ method:'unknown', id:0 })
  }
  if (id === 0 && error?.code === -32601) {
    send({ method: 'session/update', params: { sessionId: 'thread', update: {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'acp' } } } })
    send({ id: global.promptId, result: { stopReason: 'end_turn' } })
  }
})
`, { mode: 0o700 })
  const ledger = await openLedger(dir.path, { reference: id => id, resolveSecret: async () => key })
  const registry = new ProcessRegistry('routes')
  try {
    for (const mode of ['acp', 'exec', 'direct']) {
      const result = await ledger.serial(() => ledger.command({ type: 'command', operationId: mode, body: {
        kind: 'dispatch', runId: 'run', taskId: mode, prompt: 'first', projectId: dir.path,
        execution: { routeId: mode === 'direct' ? 'api' : 'Proxy', profile: 'f', permissionMode: 'read-only',
          transport: mode === 'exec' ? 'exec' : undefined },
      } }))
      if (result.type !== 'receipt' || result.result.status !== 'accepted') throw Error('Rejected dispatch')
      const { turnId, attemptId, sessionId } = result.result
      await vi.waitFor(() => expect(ledger.item('report/' + turnId)).toBe(mode))
      if (mode === 'direct') {
        await ledger.serial(() => ledger.command({ type: 'command', operationId: 'more',
          body: { kind: 'resume', attemptId: attemptId!, sessionId: sessionId!, prompt: 'second' } }))
        await vi.waitFor(() => expect(seen).toEqual([['first'], ['first', 'direct', 'second']]))
      }
    }
    await ledger.drain()
    const usage = await ledger.admin.request({ type: 'provider.admin', requestId: 'report', command: { kind: 'usage', routeId: 'api' } })
    expect(usage.result).toMatchObject({ totals: { input: 4, output: 2 } })
    for (const pid of new Set(readFileSync(file('pids'), 'utf8').trim().split(' ').map(Number))) registry.registerDetached(pid)
  } finally {
    await ledger.close()
    expect(registry.sample()).toMatchObject({ residualProcesses: 0, unknown: [] })
  }
})

it('dispatches profiles sharing a model ID to their own local service with its own key', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-scope-'))
  const seen: string[] = []
  const keys = new Map(['a','b'].map(id => [id,randomBytes(16).toString('hex')]))
  await using api = createServer(async (req,res) => {
    let body=''
    for await (const chunk of req) body += chunk
    const id = req.url!.split('/')[1]
    if (req.headers.authorization !== 'Bearer '+keys.get(id) || JSON.parse(body).model !== 'shared') {
      res.writeHead(401).end()
      return
    }
    seen.push(id)
    res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:'received-'+id}}]}))
  })
  api.listen(0,'127.0.0.1')
  await once(api,'listening')
  const base='http://127.0.0.1:'+(api.address() as AddressInfo).port
  const modelServices=['a','b'].map(id => ({id,name:id,protocol:'openai-chat',baseUrl:base+'/'+id,models:['shared','extra']}))
  writeFileSync(join(dir.path,'settings.json'),JSON.stringify({modelServices,customProviders:[{
    id:'my-relay',name:'my-relay',runMode:'direct',protocol:'openai-chat',baseUrl:base+'/a',network:{mode:'direct'},
    bindings:modelServices.map(s=>({routeId:'my-relay--'+s.id,serviceId:s.id,models:['shared']})),
    modelProfiles:[{id:'default',alias:'默认',model:'shared',serviceId:'a'},{id:'work',alias:'编排',model:'shared',serviceId:'b'}]
  }]}))
  const ledger=await openLedger(dir.path,{reference:id=>id,resolveSecret:async id=>keys.get(id)!})
  try {
    for(const id of ['a','b']) {
      const result=await ledger.serial(()=>ledger.command({type:'command',operationId:id,body:{
        kind:'dispatch',runId:'run',taskId:id,prompt:'hello',projectId:dir.path,
        execution:{routeId:'my-relay',profile:id==='a'?undefined:'编排',permissionMode:'read-only'}
      }}))
      if(result.type!=='receipt'||result.result.status!=='accepted') throw Error('Rejected dispatch')
      const {turnId}=result.result
      await vi.waitFor(()=>expect(ledger.item('report/'+turnId)).toBe('received-'+id))
    }
    expect(seen).toEqual(['a','b'])
  } finally { await ledger.close() }
})
