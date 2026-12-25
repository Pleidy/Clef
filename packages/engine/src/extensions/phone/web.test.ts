import { execFileSync } from 'node:child_process'
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import { expect, it } from 'vitest'
import type { Check } from '@clef/wire'
import { webPairing } from './web.ts'

it('redeems a short reference once and requires both confirmations, browser proof and active access', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-web-'))
  const cert = join(dir.path, 'tls.pem'), key = join(dir.path,'key.pem')
  const cfg = join(dir.path,'tls.conf')
  writeFileSync(cfg, '[req]\ndistinguished_name=dn\nx509_extensions=server\n[dn]\n[server]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=CA:TRUE\n')
  execFileSync('openssl', ['req','-new','-x509','-nodes','-newkey','rsa:2048','-days','1','-config',cfg,'-subj','/CN=127.0.0.1','-out',cert,'-keyout',key], { stdio: 'ignore' })
  const reserve = createServer()
  await new Promise<void>(resolve => reserve.listen(0,'127.0.0.1',resolve))
  const { port } = reserve.address() as {port: number}
  await new Promise<void>(resolve => reserve.close(() => resolve()))
  writeFileSync(join(dir.path,'phone-https.json'), JSON.stringify({ cert, key, port }))
  const ca = getCACertificates()
  let proof = '', device = '', check: Check | undefined, active = false
  const received: unknown[] = []
  let readOnly = false
  const ids = ['chat',...Array.from({length:64},(_,i)=>'chat'+i)]
  const attempt = (id: string) => id==='chat' ? 'active' : 'attempt-'+id
  const options: Parameters<typeof webPairing>[2] = {
    ledger: { desktop:{sessionSummary:()=>undefined}, serial: (f: () => unknown) => f(),
      desktopState: () => ({ sessions: Object.fromEntries(ids.map(id=>[id,{ sessionId:id, attemptId:attempt(id), execution:{routeId:'codex'} }])), turns:{ turn:{sessionId:'chat',status:'ended',steers:[{prompt:'<extra>'}]} },
        attempts: Object.fromEntries(ids.map(id=>[attempt(id),{ attemptId:attempt(id),sessionId:id,taskId:'task',currentTurnId:'turn' }])), tasks: { task: { runId: 'run' } } }),
      command: async (request: unknown) => { received.push(request); return { type: 'receipt', result: { status: 'accepted' } } },
    } as never,
    paused: () => false, digest: () => proof, catalog: () => ({ profiles: [{ routeId: 'codex' }], projects: [] }), revoke() { active = false },
    device: id => active && id === device ? { deviceId: id, name: 'web', status: 'active', access: readOnly ? 'readOnly' : 'control', host: 'h', generation: 1 } : undefined,
  }
  await expect(webPairing(dir.path, '127.0.0.1', options)).rejects.toThrow()
  let web: Awaited<ReturnType<typeof webPairing>>
  try {
    setDefaultCACertificates([...ca, readFileSync(cert,'utf8')])
    web = await webPairing(dir.path, '127.0.0.1', options)
    const invite = (expires: number) => new URL(web!.invite({ expires, app: 'private-material', begin(c) { check = c },
      save(id, hash) { active = true; device = id; proof = hash }, cancel() { web!.cancel() } }))
    const url = invite(Date.now()+120000)
    expect(url.href).not.toContain('private-material')
    let cookie = ''
    function requestJSON(path: string, ref = '', authorized = true, extra = {}) {
      return new Promise<{ status: number; body: { profiles?: { id: string }[] } }>((resolve, reject) => {
        const req = request(url.origin + '/' + path, { method:'POST', agent:false, headers: {
          'Content-Type':'application/json', 'X-Clef':'web', Origin:url.origin, Cookie:authorized ? cookie : '' } }, res => {
          cookie = res.headers['set-cookie']?.[0].split(';')[0] ?? cookie
          let text = ''
          res.setEncoding('utf8')
          res.on('data', chunk => { text += chunk })
          res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(text) }))
        })
        req.on('error', reject)
        req.end(JSON.stringify({ ref, ...extra }))
      })
    }
    const post = async (...args: Parameters<typeof requestJSON>) => (await requestJSON(...args)).status
    expect(await post('begin',url.hash.slice(1))).toBe(200)
    expect(await post('begin',url.hash.slice(1))).toBe(403)
    expect(await post('confirm','',false)).toBe(403)
    expect(await post('confirm')).toBe(200)
    expect(active).toBe(false)
    check!.confirm()
    expect(await post('status')).toBe(200)
    expect(active).toBe(true)
    const catalog = await requestJSON('sessions')
    expect(catalog.status).toBe(200)
    expect(catalog.body).toMatchObject({rows:expect.arrayContaining([expect.objectContaining({session:'chat63'})])})
    expect(await requestJSON('detail','',true,{session:'gone'})).toMatchObject({status:200,body:{deleted:true}})
    expect(await requestJSON('detail','',true,{session:'chat'})).toMatchObject({body:{turns:[{steers:[{prompt:'<extra>'}]}]}})
    const message = { prompt: '检查', profileId: catalog.body.profiles![0].id,
      projectId: 'clef:temporary', operation: crypto.randomUUID() }
    expect(await requestJSON('send', '', true, { ...message, profileId: 'expired' }))
      .toEqual({ status: 200, body: { ok: false, stale: true } })
    expect(received).toHaveLength(0)
    expect(await post('send', '', true, message)).toBe(200)
    expect(received[0]).toMatchObject({ body: { kind: 'dispatch', execution: {routeId: 'codex'}, prompt: '检查' } })
    const reply = { ...message, operation: crypto.randomUUID(), session: 'chat', attempt: 'active' }
    expect(await post('send', '', true, { ...reply, attempt: 'stale' })).toBe(403)
    expect(await post('send', '', true, reply)).toBe(200)
    expect(received[1]).toMatchObject({ body: { kind: 'resume', attemptId: 'active', sessionId: 'chat' } })
    readOnly = true
    expect(await post('detail', '', true, { session: 'chat' })).toBe(200)
    expect(await post('send', '', true, reply)).toBe(403)
    expect(received).toHaveLength(2)
    expect(await post('answer')).toBe(403)
    expect(await post('merge')).toBe(403)
    expect(await post('logout')).toBe(200)
    expect(await post('sessions')).toBe(403)
    expect(await post('begin',invite(0).hash.slice(1))).toBe(403)
  } finally { await web?.close(); setDefaultCACertificates(ca) }
})
