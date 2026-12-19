import { t } from './language'
import { useEffect, useRef, useState } from 'react'
import { colors } from '@clef/design-tokens'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebglAddon } from '@xterm/addon-webgl'
import type { TerminalTab } from '@clef/contracts'
import { Folder, Maximize2, Minimize2, Plus, Terminal as Prompt, X } from '@clef/desktop-ui'
import type { SessionRow } from '../ports'
import { useCompact } from './shell'
import '@xterm/xterm/css/xterm.css'
import './terminal.css'

const api = window.clef
type Size = { cols: number; rows: number }

function Screen({ tab, active, size, error }: {
  tab: TerminalTab; active: boolean; size: (size: Size) => void; error: (reason: string) => void
}) {
  const element = useRef<HTMLDivElement>(null)
  const screen = useRef<{ terminal: Terminal; fit: FitAddon; offset: number }>(null)
  const refit = useRef<() => void>(undefined)
  const { id } = tab
  const compact = useCompact()

  useEffect(() => () => { screen.current?.terminal.dispose() }, [])
  useEffect(() => {
    if (!active) return
    const container = element.current!
    const scheme = matchMedia('(prefers-color-scheme: dark)')
    const theme = () => {
      const mode = document.documentElement.style.colorScheme
      const c = colors[mode === 'dark' || (mode !== 'light' && scheme.matches) ? 'dark' : 'light']
      return { background: c.surface, foreground: c.ink, cursor: c.accent, green: c.green, blue: c.accent,
        brightBlue: c.accent, brightBlack: c.muted, red: c.red, yellow: c.amber, selectionBackground: c.active }
    }
    if (!screen.current) {
      const terminal = new Terminal({
        cursorStyle: 'bar', fontFamily: 'Menlo, monospace', lineHeight: 1.35,
        cols: tab.cols, rows: tab.rows,
      })
      const fit = new FitAddon()
      terminal.loadAddon(fit)
      terminal.open(container)
      screen.current = { terminal, fit, offset: 0 }
    }
    const view = screen.current
    const { terminal, fit } = view
    terminal.options.fontSize = compact ? 12 : 13
    const update = () => { terminal.options.theme = theme() }
    update()
    scheme.addEventListener('change', update)
    const gl = new WebglAddon()
    terminal.loadAddon(gl)
    gl.onContextLoss(() => gl.dispose())
    const failed = () => error(t('终端连接已断开，请重新打开面板。', 'Terminal disconnected. Reopen the panel.'))
    const listen = api.onTerminal(event => {
      if (event.id !== id || event.kind !== 'output') return
      const data = Uint8Array.from(atob(event.data), char => char.charCodeAt(0))
      if (event.offset > view.offset) {
        terminal.reset()
        terminal.writeln(t('此处缺少 ', 'Missing ') + (event.offset - view.offset) + t(' 字节', ' bytes'))
      }
      const skip = Math.max(0, view.offset - event.offset)
      if (skip >= data.length) return
      terminal.write(data.subarray(skip))
      view.offset = event.offset + data.length
    })
    void api.terminal({ kind: 'watch', id, offset: view.offset }).catch(failed)
    const input = terminal.onData(data => {
      if (!tab.exit) void api.terminal({ kind: 'input', id, data }).catch(failed)
    })
    let previous: Size | undefined
    const resize = () => {
      fit.fit()
      const { cols, rows } = terminal
      size({ cols, rows })
      if (!tab.exit && (cols !== previous?.cols || rows !== previous.rows)) {
        previous = { cols, rows }
        void api.terminal({ kind: 'resize', id, cols, rows }).catch(failed)
      }
    }
    refit.current = resize
    const observer = new ResizeObserver(resize)
    observer.observe(container)
    resize()
    return () => {
      scheme.removeEventListener('change', update)
      input.dispose()
      observer.disconnect()
      refit.current = undefined
      listen()
      gl.dispose()
    }
  }, [active, id, !!tab.exit])
  useEffect(() => {
    const view = screen.current
    const fontSize = compact ? 12 : 13
    if (view && view.terminal.options.fontSize !== fontSize) {
      view.terminal.options.fontSize = fontSize
      refit.current?.()
    }
  }, [compact])
  // Only selecting a tab should move keyboard focus, not resizing or process exit.
  useEffect(() => { if (active) screen.current?.terminal.focus() }, [active])
  return <div className="ts-screen" hidden={!active} ref={element} />
}

export default function TerminalPanel({ row, dismiss, disconnected }: { row?: SessionRow; dismiss?(): void; disconnected?: boolean }) {
  const [expanded, expand] = useState(false)
  function workspace(tabs: TerminalTab[]) {
    return row ? tabs.filter(tab => tab.cwd === row.projectId) : tabs
  }
  const [tabs, setTabs] = useState<TerminalTab[]>([])
  const [active, setActive] = useState('')
  const [size, setSize] = useState<Size>({ cols: 80, rows: 24 })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  const activeTab = tabs.find(tab => tab.id === active)

  async function open() {
    setBusy(true)
    setError('')
    try {
      const next = await api.terminal({ kind: 'open', ...size }, row?.turnId)
      if (next) { setTabs(workspace(next)); setActive(next.at(-1)!.id) }
    } catch { setError(t('无法启动终端，请检查项目目录和引擎连接。', 'Could not start the terminal. Check the project folder and engine connection.')) }
    finally { setBusy(false) }
  }

  useEffect(() => {
    if (disconnected) return
    let mounted = true
    setError('')
    void api.terminal({ kind: 'list' }).then(list => {
      if (!mounted) return
      const current = workspace(list!)
      if (!current.length && busy) return open()
      setTabs(current)
      setActive(id => current.some(tab => tab.id === id) ? id : current[0]?.id ?? '')
      setBusy(false)
    }).catch(() => { setBusy(false); setError(t('引擎未连接', 'Engine disconnected')) })
    const remove = api.onTerminal(event => {
      if (event.kind === 'exit') {
        setTabs(current => current.map(tab => tab.id !== event.id || tab.exit ? tab :
          { ...tab, exit: { code: event.code, signal: event.signal } }))
      }
    })
    return () => {
      mounted = false
      remove()
      void api.terminal({ kind: 'watch', id: null, offset: 0 }).catch(() => {})
    }
  }, [disconnected, row?.projectId])

  async function close(id: string) {
    setBusy(true)
    try {
      const next = await api.terminal({ kind: 'close', id })
      if (!next) return
      const current = workspace(next)
      setTabs(current)
      if (id === active) setActive(current.at(-1)?.id ?? '')
    } catch { setError(t('无法确认进程退出，请检查终端状态。', 'Exit unconfirmed. Check terminal status.')) }
    finally { setBusy(false) }
  }

  return <div className="ts-panel" data-expanded={expanded}>
    <div className="ts-head">
      <div className="ts-tabs" role="tablist">
        {tabs.map((tab, i) => <div key={tab.id} className={tab.id === active ? 'selected' : ''}>
          <button role="tab" title={[tab.cwd, 'PID ' + tab.pid, tab.id === active && size.cols + ' × ' + size.rows].filter(Boolean).join(' · ')} aria-selected={tab.id === active} onClick={() => setActive(tab.id)}>
            {tab.exit ? '○' : <Prompt size={16}/>} {tab.shell} {i + 1}
          </button>
          <button aria-label={t('关闭终端 ', 'Close terminal ') + (i + 1)} disabled={busy} onClick={() => close(tab.id)}><X size={13}/></button>
        </div>)}
      </div>
      <button disabled={busy} aria-label={t('新建终端', 'New terminal')} onClick={open}><Plus size={16}/></button>
      <span className="stretch"/>
      {dismiss && <>
        <button aria-label={expanded ? t('还原', 'Restore') : t('最大化', 'Maximize')} onClick={() => expand(!expanded)}>
          {expanded ? <Minimize2 size={15}/> : <Maximize2 size={15}/>}
        </button>
        <button aria-label={t('收起终端', 'Hide terminal')} onClick={dismiss}><X size={16}/></button>
      </>}
    </div>
    {tabs.map(tab => <Screen key={tab.id} tab={tab} active={!disconnected && tab.id === active} size={setSize} error={setError}/>)}
    {!tabs.length && <div className="ts-empty">{busy ? t('正在连接…', 'Connecting…') : <button onClick={open}>{t('新建终端', 'New terminal')}</button>}</div>}
    {(disconnected || error || activeTab?.exit) && <div className="ts-status" role="status">
      <Folder size={14}/>
      <span className="clip" title={activeTab?.cwd}>{disconnected ? t('本机引擎已断开', 'Local engine disconnected') : error || (activeTab?.exit ?
        t('已退出 · ', 'Exited · ') + (activeTab.exit.signal ?? activeTab.exit.code ?? t('宿主失联', 'Host disconnected')) : activeTab?.cwd)}</span>
      <span className="stretch"/>
    </div>}
  </div>
}
