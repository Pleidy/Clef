import { spawn } from 'node:child_process'
import { constants } from 'node:os'
import pty from 'node-pty'
import { terminalGroups } from './terminal.ts'
import { Backlog, BUFFER_BYTES } from './backlog.ts'
import type { Channel, Clock, Exit, Launch, Watermark } from './ports.ts'

function environment(request: Launch) {
  const env: Record<string, string> = {}
  for (const key of ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TERM', 'COLORTERM', 'LANG', 'LC_ALL', 'LC_CTYPE',
    'CLEF_PARENT_ATTEMPT', 'CLEF_DATA_DIR', 'CLEF_PROVIDER_API_KEY',
    'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
    'CODEX_HOME', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN',
    'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL',
    'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL',
    'GEMINI_CLI_HOME', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_MODEL', 'GOOGLE_GENAI_USE_VERTEXAI',
    'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION', 'GOOGLE_APPLICATION_CREDENTIALS',
    'GEMINI_HOME', 'AGY_CLI_DISABLE_AUTO_UPDATE', 'AGY_LLM_GATEWAY_API_KEY',
    'AGY_LLM_GATEWAY_MODELS', 'AGY_LLM_GATEWAY_URL', 'AGY_LLM_GATEWAY_WIRE_PROTOCOL',
    'XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME',
    'OPENCODE_API_KEY', 'OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'OPENCODE_CONFIG_CONTENT', 'OPENCODE_DISABLE_AUTOUPDATE',
    'PI_CODING_AGENT_DIR', 'PI_API_KEY', 'DSH_HOME', 'DSH_PERMISSION_MODE', 'DEEPSEEK_API_KEY',
    ...(request.secretEnvKey ? [request.secretEnvKey] : [])]) {
    const value = request.env[key]
    if (value !== undefined) env[key] = value
  }
  return env
}

function signalGroup(pid: number, signal: NodeJS.Signals | 0) {
  try {
    process.kill(-pid, signal)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
    throw error
  }
}

export class Child {
  readonly pid: number
  readonly backlog = new Backlog()
  private readonly write: (data?: Buffer) => Promise<void>
  readonly flow?: (connected: boolean) => void
  private readonly flush: () => void
  private readonly graceMs: number
  readonly terminal?: pty.IPty & { ptsName: string }
  private readonly cwd: string
  private readonly shell: string
  private readonly proxyEnv?: Record<string, string>
  private stopGroups?: Set<number>
  private cancelStop?: () => void
  private closed = false
  private closing = false
  inputSeq = 0
  exited = false

  constructor(request: Launch, flush: () => void) {
    this.flush = flush
    this.graceMs = request.stopGraceMs ?? 300
    const { file, args, cwd } = request
    this.cwd = cwd
    this.shell = file
    const env = environment(request)
    if (request.mode === 'pipe') this.proxyEnv = Object.fromEntries(Object.entries(env).filter(([key]) => /^(http|https|all|no)_proxy$/i.test(key)))
    if (request.mode === 'pty') {
      // forkpty / POSIX_SPAWN_SETSID creates a separate session and group.
      const terminal = pty.spawn(file, args, { cwd, env, encoding: null, cols: request.cols, rows: request.rows })
      this.terminal = terminal as pty.IPty & { ptsName: string }
      this.pid = terminal.pid
      terminal.onData(data => this.output('pty', Buffer.from(data)))
      terminal.onExit(({ exitCode, signal }) => {
        const name = Object.entries(constants.signals).find(([, n]) => n === signal)?.[0]
        this.exit({ type: 'exit', code: signal ? null : exitCode, signal: name ? name as NodeJS.Signals : null })
      })
      // node-pty accepts writes into its own FIFO. In canonical mode EOT signals EOF.
      this.write = async data => terminal.write(data ?? Buffer.from([4]))
    } else {
      const child = spawn(file, args, { cwd, env, detached: true, stdio: 'pipe' })
      child.on('error', () => this.inputClosed())
      if (!child.pid) throw new Error('Spawn failed')
      this.pid = child.pid
      let paused = false
      let draining = false
      // Reserve room for both pipes to drain after exit, even with a stalled ACK.
      const update = () => {
        const block = this.backlog.connected && this.backlog.pendingBytes >= (draining ? BUFFER_BYTES : BUFFER_BYTES * 3 / 4)
        if (paused === block) return
        paused = block
        for (const pipe of [child.stdout, child.stderr]) {
          if (paused) pipe.pause()
          else pipe.resume()
        }
      }
      this.backlog.connected = true
      this.flow = connected => {
        this.backlog.connected = connected
        update()
      }
      this.flush = () => {
        update()
        flush()
      }
      const secrets = Object.entries(env).filter(([key, value]) => value && (key === request.secretEnvKey || /_(API_KEY|TOKEN)$/.test(key)))
        .flatMap(([, value]) => [...new Set([value, JSON.stringify(value).slice(1, -1)])].map(s => Buffer.from(s)))
        .sort((a, b) => b.length - a.length)
      const drains: (() => void)[] = []
      for (const channel of ['stdout', 'stderr'] as const) {
        const pipe = child[channel]
        if (!secrets.length) {
          pipe.on('data', (bytes: Buffer) => this.output(channel, bytes))
          continue
        }
        // Keep partial matches private to this pipe until the next chunk.
        let prefix = Buffer.alloc(0)
        pipe.on('data', (chunk: Buffer) => {
          const bytes = prefix.length ? Buffer.concat([prefix, chunk]) : chunk
          let offset = 0
          while (offset < bytes.length) {
            let next = bytes.length
            let length = 0
            for (const secret of secrets) {
              const index = bytes.indexOf(secret, offset)
              if (index !== -1 && index < next) {
                next = index
                length = secret.length
              }
            }
            if (!length) break
            if (offset < next) this.backlog.data(channel, bytes.subarray(offset, next))
            offset = next + length
            this.backlog.data(channel, Buffer.alloc(length, 42), true)
          }
          let end = bytes.length
          for (const secret of secrets) {
            for (let n = Math.min(secret.length - 1, bytes.length - offset); n > bytes.length - end; n--) {
              if (bytes.subarray(-n).equals(secret.subarray(0, n))) end = bytes.length - n
            }
          }
          if (end > offset) this.backlog.data(channel, bytes.subarray(offset, end))
          prefix = Buffer.from(bytes.subarray(end))
          this.flush()
        })
        const drain = () => {
          if (prefix.length) this.output(channel, prefix)
          prefix = Buffer.alloc(0)
        }
        drains.push(drain)
        pipe.once('end', drain)
      }
      child.stdin.on('error', () => this.inputClosed())
      child.stdin.on('close', () => this.inputClosed())
      child.once('exit', (code, signal) => {
        signalGroup(this.pid, 'SIGKILL')
        const timeout = paused ? 5000 : 500
        draining = true
        update()
        // A detached descendant can keep a pipe open. Allow up to 5 s under
        // backpressure, otherwise keep the usual 500 ms inherited-pipe grace.
        const timer = setTimeout(() => {
          for (const drain of drains) drain()
          child.stdout.destroy()
          child.stderr.destroy()
          child.stdin.destroy()
          this.exit({ type: 'exit', code, signal })
        }, timeout)
        child.once('close', () => {
          clearTimeout(timer)
          if (!this.exited) this.exit({ type: 'exit', code, signal })
        })
      })
      this.write = data => new Promise<void>((resolve, reject) => {
        const done = (error?: Error | null) => error ? reject(error) : resolve()
        if (data) child.stdin.write(data, done)
        else child.stdin.end(done)
      })
    }
  }

  watermark(id: string): Watermark {
    const { sent, acknowledged, outputId, stdoutOffset } = this.backlog
    const terminal = this.terminal && { cwd: this.cwd, shell: this.shell, cols: this.terminal.cols, rows: this.terminal.rows }
    return { id, pid: this.pid, sent, acknowledged, outputId, stdoutOffset, inputSeq: this.inputSeq, terminal, proxyEnv: this.proxyEnv }
  }

  async input(seq: number, data?: string) {
    if (this.closed || this.closing || seq !== this.inputSeq + 1) throw new Error('Invalid input')
    this.inputSeq = seq
    this.closing = data === undefined
    await this.write(data === undefined ? undefined : Buffer.from(data, 'base64'))
    if (data === undefined) this.inputClosed()
  }

  stop(clock: Clock) {
    if (this.cancelStop || this.exited) return
    const groups = this.terminal ? terminalGroups(this.pid, this.terminal.ptsName) : new Set([this.pid])
    this.stopGroups = groups
    for (const group of groups) if (!signalGroup(group, 'SIGHUP')) groups.delete(group)
    if (groups.size) this.cancelStop = clock.after(this.graceMs, () => {
      for (const group of groups) signalGroup(group, 'SIGKILL')
    })
  }

  private output(channel: Channel, bytes: Buffer) {
    this.backlog.data(channel, bytes)
    this.flush()
  }

  private inputClosed() {
    if (this.closed) return
    this.closed = true
    this.backlog.notice({ type: 'inputClosed' })
    this.flush()
  }

  private exit(event: Exit) {
    this.inputClosed()
    this.exited = true
    if (this.stopGroups) {
      for (const group of this.stopGroups) if (!signalGroup(group, 0)) this.stopGroups.delete(group)
      if (!this.stopGroups.size) this.cancelStop?.()
    }
    this.backlog.notice(event)
    this.flush()
  }
}
