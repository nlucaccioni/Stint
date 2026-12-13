// SPDX-License-Identifier: GPL-3.0-or-later
// Which client cards are collapsed on the Projects tab, remembered between launches.
import { useState } from 'react'
import { loadStored, saveStored } from './storage'

const KEY = 'stint.collapsedClients'

const parseIds = (ids: unknown): Set<string> | null =>
  Array.isArray(ids) ? new Set(ids.filter((id) => typeof id === 'string')) : null

export function useCollapsedClients() {
  const [collapsed, setCollapsed] = useState(() => loadStored(KEY, parseIds) ?? new Set<string>())

  function toggle(clientId: string) {
    const next = new Set(collapsed)
    if (!next.delete(clientId)) next.add(clientId)
    setCollapsed(next)
    saveStored(KEY, [...next])
  }

  return { collapsed, toggle } as const
}
