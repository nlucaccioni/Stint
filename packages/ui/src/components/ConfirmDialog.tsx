// SPDX-License-Identifier: GPL-3.0-or-later
import type { ReactNode } from 'react'
import { Button } from './Button'
import { Dialog } from './Dialog'
import { ErrorNote } from './ErrorNote'
import styles from './Form.module.css'
import { useSubmit } from './useSubmit'

export interface ConfirmDialogProps {
  /** The question, e.g. "Un-bill Batch?" */
  title: string
  /** What happens if they go ahead. */
  children: ReactNode
  confirmLabel: string
  /** For actions that delete or replace something. */
  danger?: boolean
  /**
   * Closing afterwards is up to this (onClose means "backed out", which can have
   * its own effect: Restore Backup drops the chosen file). If it fails, the dialog
   * stays open and says why.
   */
  onConfirm: () => Promise<unknown>
  onClose: () => void
}

/** An "are you sure?" popup: a short explanation, Cancel, and the action. */
export function ConfirmDialog(props: ConfirmDialogProps) {
  const { saving, error, run } = useSubmit()
  return (
    <Dialog title={props.title} onClose={props.onClose}>
      <div className={styles.form}>
        <div className={styles.note}>{props.children}</div>
        <ErrorNote message={error} />
        <div className={styles.actions}>
          <Button onClick={props.onClose}>Cancel</Button>
          <Button
            variant={props.danger ? 'danger' : 'primary'}
            disabled={saving}
            onClick={() =>
              void run(async () => {
                await props.onConfirm()
              })
            }
          >
            {props.confirmLabel}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
