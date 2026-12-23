export interface Clock {
  after(ms: number, callback: () => void): () => void
}

export type Launch = {
  id: string
  mode: 'pipe' | 'pty'
  file: string
  args: string[]
  cwd: string
  env: Record<string, string>
  secretEnvKey?: string
  stopGraceMs?: number
  cols?: number
  rows?: number
}

export type Watermark = {
  id: string
  pid: number
  sent: number
  acknowledged: number
  outputId?: string
  stdoutOffset?: number
  proxyEnv?: Record<string, string>
  terminal?: { cwd: string; shell: string; cols: number; rows: number }
  inputSeq: number
}

export type Request =
  | { type: 'claim' }
  | ({ generation: number } & (
    | { type: 'confirm' | 'freeze' }
    | ({ type: 'spawn' } & Launch)
    | { type: 'input'; id: string; inputSeq: number; data: string }
    | { type: 'closeInput'; id: string; inputSeq: number }
    | { type: 'resize'; id: string; cols: number; rows: number }
    | { type: 'stop'; id: string }
    | { type: 'ack'; id: string; seq: number; offset: number; outputId?: string; stdoutOffset?: number }
  ))

export type Channel = 'stdout' | 'stderr' | 'pty'
export type Exit = { type: 'exit'; code: number | null; signal: NodeJS.Signals | null }
export type Notice = Exit | { type: 'inputClosed' }
export type Delivery = { id: string; offset: number } & (
  | { type: 'gap'; droppedBytes: number }
  | ({ seq: number } & (Notice | { type: 'data'; channel: Channel; data: string; sensitive?: true }))
)

export type HostMessage = { generation: number } & (
  | { type: 'offer' | 'frozen'; watermarks: Watermark[] }
  | { type: 'ready' | 'drained' }
  | { type: 'resized'; id: string }
  | { type: 'spawned'; id: string; pid: number }
  | { type: 'inputAccepted'; id: string; inputSeq: number }
  | { type: 'error'; reason: string; id?: string }
  | Delivery
)
