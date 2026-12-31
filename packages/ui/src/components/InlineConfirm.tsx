// SPDX-License-Identifier: GPL-3.0-or-later
import { useState } from 'react'
import { Button } from './Button'
import { errorMessage } from './errorMessage'
import styles from './Form.module.css'

/**
 * A button inside a dialog that asks before acting, in its own place (e.g. Delete
 * Session… in Edit Time). For a question of its own, use ConfirmDialog.
 */
export function InlineConfirm(props: {
  /** Text of the first button. */
  label: string
  question: string
  confirmLabel: string
  onConfirm: () => Promise<void>
  onError: (message: string) => void
}) {
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)

  if (!confirming) {
    return (
      <div>
        <Button size="sm" variant="danger" onClick={() => setConfirming(true)}>
          {props.label}
        </Button>
      </div>
    )
  }

  async function confirm() {
    setBusy(true)
    try {
      await props.onConfirm()
    } catch (e) {
      props.onError(errorMessage(e))
      setConfirming(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles.confirm} role="alert">
      <span>{props.question}</span>
      <Button size="sm" onClick={() => setConfirming(false)}>
        Keep
      </Button>
      <Button size="sm" variant="danger" disabled={busy} onClick={() => void confirm()}>
        {props.confirmLabel}
      </Button>
    </div>
  )
}
