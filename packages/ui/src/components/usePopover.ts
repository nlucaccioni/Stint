// SPDX-License-Identifier: GPL-3.0-or-later
// For a panel that opens beside its button (Select, Menu, the calendar, …). It's a
// native popover: the browser shows it above everything (so nothing can clip it),
// closes it on Escape or an outside click, and returns focus to the button. CSS
// anchor positioning places it; each component's CSS says on which side.
import { useId, useRef, type CSSProperties, type KeyboardEvent } from 'react'

/** Props that connect a button to the panel it opens. */
export function usePopover() {
  const id = useId()
  // useId can contain characters that aren't valid in a CSS name.
  const anchor = `--popover-${id.replace(/[^a-zA-Z0-9_-]/g, '')}`
  return {
    trigger: { popoverTarget: id, style: { anchorName: anchor } as CSSProperties },
    panel: { id, popover: 'auto' as const, style: { positionAnchor: anchor } as CSSProperties },
  }
}

/**
 * Keyboard use of a popover that's a list of buttons with this role: opening it
 * focuses the chosen one (or the first), and the arrow keys, Home and End move.
 */
export function useListKeys(role: 'option' | 'menuitem', { wrap = false } = {}) {
  const ref = useRef<HTMLDivElement>(null)

  const items = () =>
    [...(ref.current?.querySelectorAll<HTMLButtonElement>(`[role=${role}]`) ?? [])].filter(
      (b) => !b.disabled,
    )

  function onToggle(e: { newState?: string }) {
    if (e.newState !== 'open') return
    const all = items()
    ;(all.find((b) => b.getAttribute('aria-selected') === 'true') ?? all[0])?.focus()
  }

  function onKeyDown(e: KeyboardEvent) {
    const all = items()
    const last = all.length - 1
    const at = all.indexOf(document.activeElement as HTMLButtonElement)
    let next: number
    if (e.key === 'ArrowDown') next = at < last ? at + 1 : wrap ? 0 : last
    else if (e.key === 'ArrowUp') next = at > 0 ? at - 1 : wrap ? last : 0
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = last
    else return
    e.preventDefault()
    all[next]?.focus()
  }

  return { ref, onToggle, onKeyDown }
}
