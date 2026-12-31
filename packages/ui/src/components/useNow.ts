// SPDX-License-Identifier: GPL-3.0-or-later
import { useEffect, useState } from 'react'

/**
 * The current time, re-rendering every `intervalMs` while `active`. Used for live
 * clocks: elapsed time is always computed from `startedAt`, never counted up, so
 * it stays correct after sleep, lag, or a restart. `refreshOn`: also re-read the
 * clock whenever this value changes (e.g. after data that starts "now" is saved).
 */
export function useNow(active: boolean, intervalMs = 1000, refreshOn?: unknown): number {
  const [now, setNow] = useState(() => Date.now())
  // eslint-disable-next-line react-hooks/set-state-in-effect -- the clock is outside React
  useEffect(() => setNow(Date.now()), [refreshOn])
  useEffect(() => {
    if (!active) return
    const tick = () => setNow(Date.now())
    const timer = setInterval(tick, intervalMs)
    // Also refresh as soon as the window becomes visible again.
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [active, intervalMs])
  return now
}
