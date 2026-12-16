import { useLayoutEffect, useRef } from 'react'

const keys = { left: 'clef.layout.sideWidth', right: 'clef.layout.rightWidth' }
const defaults = { left: 255, right: 304 }
type Side = keyof typeof keys

export function clampSide(width: number) {
  return Math.max(200, Math.min(420, width))
}

export function clampRight(width: number, viewport: number, side: number) {
  return Math.max(260, Math.min(width, 760, Math.floor(viewport * 0.6), viewport - side - 380))
}

function layout(shell: HTMLElement, side?: Side, width?: number) {
  const left = clampSide(side === 'left' ? width! : Number(localStorage.getItem(keys.left) ?? defaults.left))
  const right = clampRight(side === 'right' ? width! : Number(localStorage.getItem(keys.right) ?? defaults.right),
    window.innerWidth, shell.classList.contains('folded') ? 0 : left)
  shell.style.setProperty('--side-width', left + 'px')
  shell.style.setProperty('--right', right + 'px')
  if (side) localStorage.setItem(keys[side], String(side === 'left' ? left : right))
}

export function ensureRightWidth(minWidth = 520) {
  const shell = document.querySelector<HTMLElement>('.app-shell')!
  const current = parseFloat(getComputedStyle(shell).getPropertyValue('--right'))
  if (current < 480) layout(shell, 'right', Math.max(current, minWidth))
}

export function usePanelWidths(collapsed: boolean) {
  const shell = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const resize = () => layout(shell.current!)
    resize()
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [collapsed])
  return shell
}

export function PanelResizer({ side }: { side: Side }) {
  const origin = useRef(0)
  const direction = side === 'left' ? 1 : -1
  return <div className="panel-resizer"
    onDoubleClick={e => layout(e.currentTarget.closest<HTMLElement>('.app-shell')!, side, defaults[side])}
    onPointerDown={e => {
      origin.current = e.currentTarget.parentElement!.offsetWidth - direction * e.clientX
      e.currentTarget.setPointerCapture(e.pointerId)
      document.documentElement.dataset.resizing = 'col'
    }}
    onPointerMove={e => {
      if (e.currentTarget.hasPointerCapture(e.pointerId))
        layout(e.currentTarget.closest<HTMLElement>('.app-shell')!, side, origin.current + direction * e.clientX)
    }}
    onLostPointerCapture={() => { delete document.documentElement.dataset.resizing }}/>
}
