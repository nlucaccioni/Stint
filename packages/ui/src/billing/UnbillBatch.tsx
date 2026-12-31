// SPDX-License-Identifier: GPL-3.0-or-later
// "Un-bill Batch?", over the batch dialog: the batch dialog's body scrolls, so a
// question asked inside it could open out of sight.
import { ConfirmDialog } from '../components/ConfirmDialog'

export interface UnbillBatchProps {
  /** How many sessions the batch releases. */
  sessionCount: number
  onConfirm: () => Promise<void>
  onClose: () => void
}

export function UnbillBatch({ sessionCount, onConfirm, onClose }: UnbillBatchProps) {
  return (
    <ConfirmDialog
      title="Un-bill Batch?"
      confirmLabel="Un-bill Batch"
      danger
      onConfirm={onConfirm}
      onClose={onClose}
    >
      {sessionCount === 1 ? 'Its 1 session becomes' : `Its ${sessionCount} sessions become`}{' '}
      unbilled again, and this batch is deleted. Your tracked time isn’t deleted.
    </ConfirmDialog>
  )
}
