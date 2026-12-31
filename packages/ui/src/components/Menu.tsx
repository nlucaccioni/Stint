// SPDX-License-Identifier: GPL-3.0-or-later
// A ⋯ button that opens a short list of actions (Edit, Archive, Delete).
// The list is a native popover (see usePopover), under the button.
import { Ellipsis } from 'lucide-react'
import { IconButton } from './IconButton'
import { useListKeys, usePopover } from './usePopover'
import styles from './Menu.module.css'

export interface MenuItem {
  label: string
  onSelect: () => void
  /** Shown in the danger color, e.g. Delete. */
  danger?: boolean
  disabled?: boolean
}

export interface MenuProps {
  /** Accessible name for the button, e.g. "Actions for Acme Studio". */
  label: string
  items: readonly MenuItem[]
}

export function Menu({ label, items }: MenuProps) {
  const { trigger, panel } = usePopover()
  // Going past either end wraps around, as in a native menu.
  const { ref: listRef, onToggle, onKeyDown } = useListKeys('menuitem', { wrap: true })

  return (
    <>
      <IconButton label={label} aria-haspopup="menu" className={styles.trigger} {...trigger}>
        <Ellipsis aria-hidden />
      </IconButton>
      <div
        {...panel}
        ref={listRef}
        role="menu"
        aria-label={label}
        className={styles.menu}
        onToggle={onToggle}
        onKeyDown={onKeyDown}
      >
        {items.map((item) => (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            className={styles.item}
            data-danger={item.danger || undefined}
            disabled={item.disabled}
            onClick={() => {
              listRef.current?.hidePopover()
              item.onSelect()
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
    </>
  )
}
