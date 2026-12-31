// SPDX-License-Identifier: GPL-3.0-or-later
// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

// Stands in for the main process: what it has saved, and who listens for its events.
const main = vi.hoisted(() => {
  const state = { clients: [{ id: 'c1' }], projects: [{ id: 'p1' }] }
  const listeners = new Map<string, Set<() => void>>()
  const ok = async (value: unknown) => ({ ok: true, value })
  ;(window as { stintBridge: unknown }).stintBridge = {
    listClients: () => ok(state.clients),
    listProjects: () => ok(state.projects),
    listBudgets: () => ok([]),
    on: (event: string, listener: () => void) => {
      const set = listeners.get(event) ?? new Set()
      listeners.set(event, set.add(listener))
      return () => set.delete(listener)
    },
  }
  const send = (event: string) => listeners.get(event)?.forEach((listener) => listener())
  const listening = () => [...listeners.values()].reduce((n, set) => n + set.size, 0)
  return { state, send, listening }
})

import { useCatalog } from './useCatalog'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('reloads when another window changes a client or project', async () => {
  let shown: string[] = []
  function Page() {
    shown = useCatalog().projects.map((p) => p.id)
    return null
  }
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(createElement(Page)))
  expect(shown).toEqual(['p1'])

  main.state.projects = [{ id: 'p1' }, { id: 'new' }]
  await act(async () => main.send('catalogChanged'))
  expect(shown).toEqual(['p1', 'new'])

  act(() => root.unmount())
  expect(main.listening()).toBe(0)
})
