// SPDX-License-Identifier: GPL-3.0-or-later
// A session filter remembered between launches (the Totals tab's), like the
// collapsed client cards: a per-device view preference, so it lives in this
// window's localStorage rather than the database.
import { useState } from 'react'
import { NO_FILTER, parseSessionFilter, type SessionFilter } from '@stint/core'

function load(key: string): SessionFilter {
  try {
    return parseSessionFilter(JSON.parse(localStorage.getItem(key) ?? 'null')) ?? NO_FILTER
  } catch {
    return NO_FILTER // unreadable: start from no filter
  }
}

export function useStoredFilter(key: string) {
  const [filter, setFilter] = useState(() => load(key))

  function change(next: SessionFilter) {
    setFilter(next)
    try {
      localStorage.setItem(key, JSON.stringify(next))
    } catch {
      // Storage unavailable: it just won't be remembered.
    }
  }

  return [filter, change] as const
}
