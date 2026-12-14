import type { OutputChunk } from '@clef/contracts'

export type OutputPage = OutputChunk & { nextOffset: number }

export type OutputEvent =
  | ({ type: 'data' } & OutputPage)
  | { type: 'gap'; commandId: string; offset: number; droppedBytes: number }

export type Subscriber = (event: OutputEvent) => void
