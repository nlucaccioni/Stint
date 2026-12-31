// SPDX-License-Identifier: GPL-3.0-or-later
// Renders components into a simulated page and finds things the way a user would.
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach } from 'vitest'
import type { Client, Project } from '@stint/core'

// Tells React that act() is in use, so updates are applied before each check.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// The simulated page may lack these browser features; the components only need them to exist.
HTMLElement.prototype.hidePopover ??= () => {}
HTMLDialogElement.prototype.showModal ??= () => {}

let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
})

export function render(element: ReactElement) {
  const container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  act(() => root!.render(element))
}

export const all = <T extends Element = HTMLElement>(selector: string) => [
  ...document.querySelectorAll<T>(selector),
]

/** The one button with this text or accessible name. */
export function button(name: string): HTMLButtonElement {
  const found = all<HTMLButtonElement>('button').filter(
    (b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name,
  )
  if (found.length !== 1) throw new Error(`${found.length} buttons named "${name}"`)
  return found[0]!
}

export function click(target: string | Element) {
  const el = typeof target === 'string' ? button(target) : target
  act(() => el.dispatchEvent(new MouseEvent('click', { bubbles: true })))
}

const sync = { createdAt: 0, updatedAt: 0, deviceId: 'd', deletedAt: null }

export function client(edits: Partial<Client> & { id: string }): Client {
  return {
    ...sync,
    name: edits.id,
    sortKey: edits.id,
    color: '#58eeff',
    hourlyRateCents: 10_000,
    currency: 'USD',
    archived: false,
    ...edits,
  }
}

export function project(edits: Partial<Project> & { id: string; clientId: string }): Project {
  return {
    ...sync,
    name: edits.id,
    sortKey: edits.id,
    hourlyRateCents: null,
    billableByDefault: true,
    archived: false,
    billingType: 'hourly',
    ...edits,
  }
}
