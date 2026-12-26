import { requireNativeModule, requireNativeView } from 'expo'
import type { ViewProps } from 'react-native'

export type Connection =
  | 'unauthorized'
  | 'connecting'
  | 'reconnecting'
  | 'connected'
  | 'permission'
  | 'offline'
  | 'replaced'
  | 'closed'
export type VideoStatus = {
  transport: string
  stage: string
  codec: string
  fps: number
  rtt: number
  relayed: boolean
  route: 'lan' | 'wifi' | 'cellular'
  error: string
  screen: boolean
  selected: number
  pinned: number
  displays: { id: number; name: string }[]
}
export type FileItem = {
  id: number
  name: string
  size: number
  offset: number
  state: 'queued' | 'confirm' | 'progress' | 'paused' | 'done' | 'cancelled'
  outgoing: boolean
  image: boolean
}
export type Activity = {
  item?: FileItem
  phase?: string
  rms?: number
  caption?: string
  notice?: string
  locked?: boolean
  privacy?: boolean
}
export type ChatSpeech = {
  id: string
  phase: 'listening' | 'partial' | 'done' | 'interrupted' | 'microphone' | 'permission' | 'unavailable' | 'failed'
  text?: string
}
interface Remote {
  startChatDictation(id: string): Promise<boolean>
  endChatDictation(id: string, commit: boolean): Promise<void>
  addListener(name: 'chatSpeech', listener: (e: ChatSpeech) => void): { remove(): void }
  addListener(name: 'chatLevel', listener: (e: { id: string; rms: number }) => void): { remove(): void }
  addListener(name: 'activity', listener: (e: Activity) => void): { remove(): void }
  transfer(
    action: 'read' | 'write' | 'files' | 'photos' | 'pause' | 'resume' | 'cancel' | 'share' | 'save',
    id: number,
  ): Promise<void>
  privacy(on: boolean): Promise<void>
  unlock(): Promise<void>
  dictation(on: boolean): Promise<void>
  addListener(name: 'video', listener: (event: VideoStatus) => void): { remove(): void }
  screen(enabled: boolean, preset: string): Promise<void>
  display(id: number): Promise<void>
  addListener(name: 'status', listener: (event: { state: Connection }) => void): { remove(): void }
  connect(
    host: string,
    id: string,
    secret: string,
    port: number,
    addresses: string[],
    relay: string,
  ): Promise<void>
  disconnect(): Promise<void>
  paste(): Promise<boolean>
  chord(key: string, mods: number): Promise<void>
  mods(value: number): Promise<void>
}
export const nativeRemote = () => requireNativeModule<Remote>('ClefRemote')
export const remoteView = () =>
  requireNativeView<ViewProps & { keyboard: boolean; trackpad: boolean }>('ClefRemote')
