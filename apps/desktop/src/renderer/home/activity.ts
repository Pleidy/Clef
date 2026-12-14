import { useEffect, useState } from 'react'
import type { TurnActivity } from '../../ports'

export function useActivity(session: string, turn: string, visible: boolean) {
  const [activity, set] = useState<TurnActivity>()
  useEffect(() => {
    if (!visible) return
    let active = true
    let stop: (() => void) | undefined
    // taskInfo registers the turn's workspace for the activity reader.
    void window.clef.taskInfo(session).then(() => {
      if (active) stop = window.clef.turnActivity(turn, false, set)
    }, () => set(undefined))
    return () => { active = false; stop?.() }
  }, [session, turn, visible])
  return activity
}
