import { lazy } from 'react'

export { Attachments, type Preview } from './attachments.tsx'
export { patchRows } from './patch.ts'
export { allowedExecution, forgetDraft, draftFor, emptyDraft, hasContent } from './drafts.ts'
export { useVisibleClock } from './clock.ts'
export { useImageZoom } from './image-zoom.ts'

export const Markdown = lazy(() => import('./markdown.tsx'))
export const Highlight = lazy(() => import('./highlight.tsx'))
export const MessageBlocks = lazy(() => import('./messages.tsx'))
export const DiffViewer = lazy(() => import('./diff.tsx'))
export const Usage = lazy(() => import('./usage.tsx'))
export const Composer = lazy(() => import('./composer.tsx'))
export const SessionManager = lazy(() => import('./sessions.tsx'))

export type * from './messages.tsx'
export type * from './diff.tsx'
export type * from './usage.tsx'
export type * from './composer.tsx'
export type * from './sessions.tsx'
export type { Appearance } from './ui.tsx'
export * from './controls.tsx'
export {
  Activity, Archive, ArrowDownToLine, ArrowLeft, ArrowRight, ArrowUp, ArrowUpFromLine, ArrowUpRight, BatteryCharging,
  Bell, BellOff, Box, Boxes, Camera, Check, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, CircleCheck, CircleHelp, FolderMinus, Plug,
  CircleX, Clock, CloudOff, Columns2, Command, Copy, CornerUpLeft, Cpu, Database, Download, Ellipsis, Eraser,
  ExternalLink, FileArchive, FileClock, FileCode, FileDiff, FileSearch, FileText, Flag, FlaskConical, Folder,
  FolderOpen, FolderPlus, GitBranch, GitFork, GitMerge, Gauge, Globe, HardDrive, History, Inbox, Info, KeyRound, Laptop,
  Layers, LayoutGrid, Link2, ListChecks, ListFilter, ListPlus, ListTree, LockKeyhole, Maximize2,
  MessageCircleQuestion, MessageSquare, MessageSquareText, MessagesSquare, Minimize2, Mic, MousePointer2, Monitor, Moon, PackageOpen,
  PanelLeft, PanelRight, PanelsTopLeft, Paperclip, Pencil, PlugZap, Plus, Power, QrCode, Radio, RefreshCw, Rows2, Search,
  Wrench, Settings, ShieldCheck, SlidersHorizontal, Smartphone, Sparkles, SquarePen, SquareTerminal, Terminal, Trash2,
  TriangleAlert, Undo2, Unplug, Wifi, WifiOff, Workflow, X,
} from 'lucide-react'
export { displayModel } from './blocks.ts'
export { AccessChoice, Choice, EffortChoice, ModelChoice } from './choice.tsx'
