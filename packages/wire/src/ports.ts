export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }

export interface Clock {
  now(): number
  schedule(ms: number, action: () => void): () => void
}

export const systemClock: Clock = {
  now: () => Date.now(),
  schedule(ms, action) {
    const timer = setTimeout(action, ms)
    return () => clearTimeout(timer)
  },
}

export interface WireSession {
  readonly phoneId?: string
  readonly closed: Promise<void>
  send(message: Json, gzip?: boolean): void
  close(): void
}

export interface Endpoint {
  maxFrameBytes?: number
  onMessage(message: Json, session: WireSession): void
}

export interface Listener extends Endpoint {
  onSession(session: WireSession): void
}
