// SPDX-License-Identifier: GPL-3.0-or-later
import type { CSSProperties } from 'react'
import styles from './ClientDot.module.css'

/** A glowing dot in a client's color, before its name (which says who it is). */
export function ClientDot(props: {
  color: string | undefined
  /** sm: in dropdowns. */
  size?: 'md' | 'sm'
}) {
  return (
    <span
      className={styles.dot}
      data-size={props.size}
      style={{ '--dot-color': props.color } as CSSProperties}
      aria-hidden
    />
  )
}
