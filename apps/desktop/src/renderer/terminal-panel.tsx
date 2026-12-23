import { t } from './language'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebglAddon } from '@xterm/addon-webgl'
import type { TerminalTab } from '@clef/contracts'
import { Folder, Maximize2, Minimize2, Plus, Terminal as Prompt, X } from '@clef/desktop-ui'
import type { SessionRow } from '../ports'
import { useCompact } from './shell'
import { terminalLabels } from './terminal-tabs'
import '@xterm/xterm/css/xterm.css'

const api = window.clef
type Size = { cols: number; rows: number }

const theme = {
  background: '#262c35', foreground: '#e9ecf1', cursor: '#4fb8b8', cursorAccent: '#1d232b',
  selectionBackground: '#7fb3c94d', selectionInactiveBackground: '#7fb3c92e',
  black: '#3a434f', red: '#ff8f97', green: '#8fdcab', yellow: '#f2c97c',
  blue: '#93b9ff', magenta: '#cfb5ff', cyan: '#7fd8dd', white: '#d5dbe4',
  brightBlack: '#8f99a7', brightRed: '#ffabb1', brightGreen: '#abe8c1', brightYellow: '#ffdc9c',
  brightBlue: '#b3ceff', brightMagenta: '#dfccff', brightCyan: '#a2e8ec', brightWhite: '#ffffff',
  scrollbarSliderBackground: '#ffffff30', scrollbarSliderHoverBackground: '#ffffff47', scrollbarSliderActiveBackground: '#ffffff60',
}

function Screen({ tab, active, size, error, title }: {
  tab: TerminalTab; active: boolean; size: (size: Size) => void; error: (reason: string) => void; title: (value: string) => void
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
    if (!screen.current) {
      const terminal = new Terminal({
        cursorStyle: 'block', fontFamily: 'Menlo, "PingFang SC", monospace', lineHeight: 1.3,
        theme, minimumContrastRatio: 4.5,
        cols: tab.cols, rows: tab.rows,
      })
      const fit = new FitAddon()
      terminal.loadAddon(fit)
      terminal.onTitleChange(title)
      terminal.buffer.onBufferChange(buffer => { if (buffer.type === 'normal') title('') })
      terminal.open(container)
      screen.current = { terminal, fit, offset: 0 }
    }
    const view = screen.current
    const { terminal, fit } = view
    terminal.options.fontSize = compact ? 12 : 13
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
  const size = useRef<Size>({ cols: 80, rows: 24 })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  const activeTab = tabs.find(tab => tab.id === active)

  const [titles, setTitles] = useState<Record<string, string>>({})
  const labels = terminalLabels(tabs, titles)
  const selected = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    selected.current?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }, [active, tabs, titles])

  function resize(next: Size) {
    size.current = next
    setTabs(current => current.map(tab => tab.id === active ? { ...tab, ...next } : tab))
  }

  async function open() {
    setBusy(true)
    setError('')
    try {
      const next = await api.terminal({ kind: 'open', ...size.current }, row?.turnId)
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
    }).catch(() => { setBusy(false); setError(t('无法连接到本机引擎。', 'Could not connect to the local engine.')) })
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
      setTitles(current => {
        const next = { ...current }
        delete next[id]
        return next
      })
      if (id === active) setActive(current.at(-1)?.id ?? '')
    } catch { setError(t('无法确认进程退出，请检查终端状态。', 'Exit unconfirmed. Check terminal status.')) }
    finally { setBusy(false) }
  }

  return <div className="ts-panel" data-expanded={expanded}>
    <div className="ts-head">
      <div className="ts-tabs" role="tablist">
        {tabs.map((tab, i) => {
          const { name, directory, number } = labels[i]
          const current = tab.id === active
          const { cols, rows } = tab
          const info = [name, tab.cwd, 'PID ' + tab.pid, cols + ' × ' + rows].join(' · ')
          return <div key={tab.id} ref={current ? selected : null} className={current ? 'selected' : ''}>
            <button role="tab" title={info} aria-selected={current} onClick={() => setActive(tab.id)}>
              {tab.exit ? <span role="img" aria-label={t('已退出', 'Exited')}>○</span> : <Prompt size={14}/>}
              <span className="clip ts-name" data-exited={!!tab.exit}>{name}</span>
              {number && <span data-exited={!!tab.exit}>{number}</span>}
              <span className="clip ts-directory">{directory}</span>
            </button>
            <button aria-label={t('关闭终端 ', 'Close terminal ') + (i + 1)} disabled={busy} onClick={() => close(tab.id)}><X size={13}/></button>
          </div>
        })}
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
    {tabs.map(tab => <Screen key={tab.id} tab={tab} active={!disconnected && tab.id === active} size={resize} error={setError}
      title={value => setTitles(current => ({ ...current, [tab.id]: value }))}/>)}
    {!disconnected && !tabs.length && <div className="ts-empty">{busy ? t('正在连接…', 'Connecting…') : <>
      <p>{t('当前没有打开的终端。', 'No terminals are open.')}</p>
      <button onClick={open}><Plus size={15}/>{t('新建终端', 'New terminal')}</button>
    </>}</div>}
    {(disconnected || error || activeTab?.exit) && <div className="ts-status" role="status">
      <Folder size={14}/>
      <span className="clip" title={activeTab?.cwd}>{disconnected ? t('与本机引擎的连接已断开。', 'The local engine disconnected.') : error || (activeTab?.exit ?
        t('已退出 · ', 'Exited · ') + (activeTab.exit.signal ?? activeTab.exit.code ?? t('宿主失联', 'Host disconnected')) : activeTab?.cwd)}</span>
      <span className="stretch"/>
      {activeTab?.exit && <button disabled={busy} onClick={open}><Plus size={14}/>{t('新建终端', 'New terminal')}</button>}
    </div>}
  </div>
}
