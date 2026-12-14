import { useLayoutEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { WebglAddon } from '@xterm/addon-webgl'
import { dark, light } from '@clef/design-tokens'
import '@xterm/xterm/css/xterm.css'
import type { CommandOutput } from '../ports'

export default function Console({ output, offset }: { output: CommandOutput; offset: number }) {
  const container = useRef<HTMLDivElement>(null)
  const state = useRef<{ terminal: Terminal; next: number }>(undefined)
  useLayoutEffect(() => {
    const node = container.current!
    const scheme = getComputedStyle(node).colorScheme
    const palette = scheme === 'dark' || (scheme === 'light dark' && matchMedia('(prefers-color-scheme: dark)').matches) ? dark : light
    const terminal = new Terminal({ disableStdin: true, convertEol: true, fontSize: 12, rows: 10, lineHeight: 1.4,
      fontFamily: 'Menlo, monospace', theme: { background: palette.rail, foreground: palette.ink,
        green: palette.green, red: palette.red, brightBlack: palette.muted } })
    terminal.open(node)
    terminal.onWriteParsed(() => {
      const { baseY, cursorY, cursorX } = terminal.buffer.active
      const rows = baseY ? terminal.rows : cursorY + Number(cursorX > 0)
      node.style.height = node.firstElementChild!.clientHeight * rows / terminal.rows + 'px'
    })
    state.current = { terminal, next: 0 }
    const observer = new ResizeObserver(() => terminal.resize(Math.max(2, Math.floor(node.clientWidth / 7.3)), 10))
    observer.observe(node)
    let addon: WebglAddon | undefined
    const visibility = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting && !addon) {
        addon = new WebglAddon()
        terminal.loadAddon(addon)
      } else if (!entry.isIntersecting && addon) {
        addon.dispose()
        addon = undefined
      }
    })
    visibility.observe(node)
    return () => {
      visibility.disconnect()
      observer.disconnect()
      terminal.dispose()
    }
  }, [output])
  useLayoutEffect(() => {
    const current = state.current!
    while (current.next < output.chunks.length) current.terminal.write(output.chunks[current.next++])
  }, [output, offset])
  return <div ref={container}/>
}
