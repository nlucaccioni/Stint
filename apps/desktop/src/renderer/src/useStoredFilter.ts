// SPDX-License-Identifier: GPL-3.0-or-later
// A session filter remembered between launches (the Totals tab's).
import { useState } from 'react'
import { NO_FILTER, parseSessionFilter, type SessionFilter } from '@stint/core'
import { loadStored, saveStored } from './storage'

export function useStoredFilter(key: string) {
  const [filter, setFilter] = useState(() => loadStored(key, parseSessionFilter) ?? NO_FILTER)

  function change(next: SessionFilter) {
    setFilter(next)
    saveStored(key, next)
  }

  return [filter, change] as const
}
