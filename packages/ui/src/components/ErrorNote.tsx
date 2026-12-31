// SPDX-License-Identifier: GPL-3.0-or-later
import styles from './ErrorNote.module.css'

/** A red box saying what went wrong; nothing while there's no message. */
export function ErrorNote({ message }: { message: string | null | undefined }) {
  if (!message) return null
  return (
    <p className={styles.error} role="alert">
      {message}
    </p>
  )
}
