import { useLayoutEffect, useRef } from 'react'
import { flushSync } from 'react-dom'

export function useImageZoom(value: number, max: number, change: (value: number) => void,
  fitPercent?: (view: HTMLElement, img: HTMLImageElement) => number) {
  const image = useRef<HTMLImageElement>(null)
  useLayoutEffect(() => {
    const img = image.current
    if (!img) return
    const view = img.parentElement!
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return
      event.preventDefault()
      if (event.deltaY === 0) return
      if (!img.complete || !img.naturalWidth) return
      const before = img.getBoundingClientRect()
      const current = value || before.width / img.naturalWidth * 100
      const fit = fitPercent ? fitPercent(view, img) : 1
      const delta = Math.max(-30, Math.min(30, event.deltaY))
      if (delta > 0 ? !value || current <= fit : current >= max) return
      const next = Math.min(max, current * Math.exp(-delta / 100))
      // Opposite pinch gestures can leave a fractional pixel above the fit width.
      const reset = delta > 0 && Math.round((next - fit) * before.width / current) <= 0
      flushSync(() => change(reset ? (fitPercent ? 0 : 1) : next))
      const box = img.getBoundingClientRect()
      view.scrollTo(
        view.scrollLeft + box.left - event.clientX + (event.clientX - before.left) * box.width / before.width,
        view.scrollTop + box.top - event.clientY + (event.clientY - before.top) * box.height / before.height
      )
    }
    view.addEventListener('wheel', wheel, { passive: false })
    return () => view.removeEventListener('wheel', wheel)
  })
  return image
}
