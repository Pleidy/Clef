import { sessionRows } from '../../commands/queries.ts'
import { history } from '../../session-features/state.ts'
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createServer, get } from 'node:https'
import { join } from 'node:path'
import { nearby, type LocalCatalog, type PairedDevice } from '@clef/contracts'
import { readLabel, type Check } from '@clef/wire'
import type { openLedger } from '../../ledger.ts'
import { task } from './tasks.ts'
import { page } from './web-page.ts'

type Ledger = Awaited<ReturnType<typeof openLedger>>
type Pair = { reference: string; expires: number; claim?: string; code?: string; desktop?: boolean; browser?: boolean
  app: string; begin(check: Check): void; save(id: string, digest: string): void; cancel(): void }
type Options = {
  ledger: Ledger; paused(): boolean; catalog(): LocalCatalog | undefined
  device(id: string): PairedDevice | undefined; digest(id: string): string | undefined; revoke(id: string): void
}
const token = () => randomBytes(32).toString('base64url')
const digest = (secret: string) => createHash('sha256').update(secret).digest('base64url')

// The only bootstrap endpoint is the TLS origin hosted by this engine. Never
// turn an arbitrary relay setting into a first-pairing endpoint.
export async function webPairing(directory: string, address: string, options: Options) {
  const file = join(directory, 'phone-https.json')
  if (!nearby(address) || !existsSync(file)) return
  const { port, cert, key } = JSON.parse(readFileSync(file, 'utf8'))
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('https-port')
  const host = address + ':' + port, origin = 'https://' + host
  let invitation: Pair | undefined
  const server = createServer({ cert: readFileSync(cert), key: readFileSync(key), minVersion: 'TLSv1.2' }, async (req, res) => {
    const send = (value: unknown, status = 200) => {
      res.statusCode = status
      res.setHeader('Content-Type','application/json')
      res.end(JSON.stringify(value))
    }
    const deny = () => send({ error: 'unavailable' }, 403)
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (req.headers.host !== host || options.paused()) return deny()
    try {
      if (req.method === 'GET' && req.url === '/') {
        const nonce = token()
        res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce + "'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        res.setHeader('Content-Type', 'text/html;charset=utf-8')
        return res.end(page(nonce))
      }
      if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json' ||
        (req.url === '/app' ? req.headers['x-clef'] !== 'app' || req.headers.origin :
          req.headers['x-clef'] !== 'web' || req.headers.origin !== origin)) return deny()
      const parts: Buffer[] = []
      let size = 0
      for await (const part of req) {
        if ((size += part.length) > 65536) return deny()
        parts.push(part)
      }
      const body = JSON.parse(Buffer.concat(parts).toString())
      const current = invitation && invitation.expires > Date.now() ? invitation : undefined
      if (req.url === '/begin' || req.url === '/app') {
        if (!current || current.claim || current.reference !== body.ref) return deny()
        if (req.url === '/app') {
          invitation = undefined
          return send({ link: current.app })
        }
        const id = 'web-' + randomUUID(), secret = token()
        const hash = digest(secret)
        current.claim = id + '.' + hash
        current.code = String(randomInt(1000000)).padStart(6, '0')
        current.begin({ phoneId: id, code: current.code, cancel: current.cancel, confirm: () => {
          if (current === invitation && current.expires > Date.now()) current.desktop = true
        } })
        res.setHeader('Set-Cookie', '__Host-clef=' + id + '.' + secret + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=2592000')
        return send({ code: current.code })
      }
      const binding = /(?:^|; )__Host-clef=(web-[a-f0-9-]{36})\.([\w-]{43})(?:;|$)/.exec(req.headers.cookie ?? '')
      if (!binding) return deny()
      const [, id, secret] = binding
      const hash = digest(secret)
      if (current && current.claim === id + '.' + hash) {
        if (req.url === '/cancel') { current.cancel(); return send({ ok: true }) }
        if (req.url === '/confirm') current.browser = true
        else if (req.url !== '/status') return deny()
        if (current.desktop && current.browser) {
          current.save(id, hash)
          invitation = undefined
          return send({ active: true })
        }
        return send({ active: false })
      }
      const d = options.device(id)
      if (d?.status !== 'active' || options.digest(id) !== hash) return deny()
      if (req.url === '/logout') { options.revoke(id); return send({ ok: true }) }
      if (req.url === '/status') return send({ active: true })
      const ledger = options.ledger
      return await ledger.serial(async () => {
        if (options.paused() || d.status !== 'active') return deny()
        const catalog = options.catalog() ?? { projects: [], profiles: [] }
        const profileId = (p: typeof catalog.profiles[number]) => JSON.stringify([p.routeId,p.profile,p.serviceId,p.model])
        if (req.url === '/sessions') {
          const sessions = sessionRows(ledger.desktopState())
          return send({ readOnly: d.access === 'readOnly', profiles: catalog.profiles.map(p => ({id: profileId(p), label: [p.routeId,p.profile ?? p.model].filter(Boolean).join(' · ')})),
            projects: [...catalog.projects.map(p => ({id:p.id,label:p.name})), {id:'clef:temporary',label:'临时工作区'}],
            rows: sessions.map(({ session, attempt, title, provider, state }) => ({ session, attempt, title: ledger.desktop.sessionSummary(session)?.title ?? readLabel(title).title ?? provider, state })) })
        }
        const state = ledger.desktopState()
        const session = typeof body.session === 'string' && Object.hasOwn(state.sessions, body.session) ? state.sessions[body.session] : undefined
        if (req.url === '/detail' && !session) return send({deleted:true})
        if (req.url === '/detail' && session) {
          const turns = history(state, session.sessionId).slice(-50)
          return send({ turns: turns.map(t => ({ input: t.input, steers:t.steers, summary: t.outcome?.summary ?? t.status })) })
        }
        if (req.url !== '/send' || d.access !== 'control' || typeof body.prompt !== 'string' || !body.prompt.trim() ||
          typeof body.operation !== 'string' || !/^[0-9a-f-]{36}$/.test(body.operation)) return deny()
        const operationId = 'web/' + body.operation
        const execution = catalog.profiles.find(p => profileId(p) === body.profileId)
        const project = body.projectId === 'clef:temporary' || catalog.projects.some(p => p.id === body.projectId)
        if (body.session != null) {
          if (!session || body.attempt !== session.attemptId) return deny()
        } else if (!execution || !project) return send({ ok: false, stale: true })
        if (session && state.tasks[state.attempts[session.attemptId].taskId].runId.startsWith('clef-external/')) return deny()
        const next = task(session ? { kind: 'resume', sessionId: session.sessionId, attemptId: session.attemptId, prompt: body.prompt } :
          { kind: 'dispatch', execution: execution!, projectId: body.projectId, runId: operationId, taskId: operationId, prompt: body.prompt }, [], catalog, id, operationId)
        if (!next) return deny()
        const receipt = await ledger.command({ type: 'command', operationId, body: next.body }, next.by)
        return send({ ok: receipt.type === 'receipt' && receipt.result.status === 'accepted' })
      })
    } catch { if (!res.headersSent) deny() }
  })
  server.requestTimeout = 10_000
  server.headersTimeout = 8000
  const close = () => new Promise<void>(resolve=>{
    invitation=undefined
    server.close(()=>resolve())
    server.closeAllConnections()
  })
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, address, () => resolve())
    })
    // Refuse to advertise a misconfigured, untrusted or wrong-host certificate.
    await new Promise<void>((resolve, reject) => {
      const request = get(origin, { timeout: 3000, agent: false }, res => {
        res.resume()
        if (res.statusCode === 200) resolve()
        else reject(Error('https-probe'))
      })
      request.once('error', reject).once('timeout', () => request.destroy(Error('timeout')))
    })
  } catch (err) { await close(); throw err }
  return { close, address, cancel() { invitation = undefined },
    invite(p: Pick<Pair, 'app' | 'expires' | 'begin' | 'save' | 'cancel'>) {
      invitation = { ...p, expires: Math.min(p.expires, Date.now() + 120_000), reference: token() }
      return origin + '/#' + invitation.reference
    } }
}
