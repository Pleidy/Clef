import { useEffect, useState, type RefObject } from 'react'

// Visible session and tool times share one wake-up, independently of the rest of the page.
const clocks = new Set<(now: number) => void>()
let timer: number | undefined
function tick() {
  const now = Date.now()
  for (const update of clocks) update(now)
}

export function useVisibleClock(ref: RefObject<HTMLElement | null>, live: boolean) {
  const [now, update] = useState(Date.now)
  useEffect(() => {
    if (!live) return
    const element = ref.current!
    let inView = false
    function sync() {
      element.toggleAttribute('data-ticking', inView && !document.hidden)
      if (inView && !document.hidden) {
        update(Date.now())
        clocks.add(update)
        timer ??= window.setInterval(tick, 1000)
      } else {
        clocks.delete(update)
        if (!clocks.size) {
          window.clearInterval(timer)
          timer = undefined
        }
      }
    }
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting
      sync()
    })
    observer.observe(element)
    document.addEventListener('visibilitychange', sync)
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', sync)
      inView = false
      sync()
    }
  }, [ref, live])
  return now
}
