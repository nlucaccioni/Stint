// SPDX-License-Identifier: GPL-3.0-or-later
// "Un-bill Batch?", over the batch dialog: the batch dialog's body scrolls, so a
// question asked inside it could open out of sight.
import { Button } from '../components/Button'
import { Dialog } from '../components/Dialog'
import formStyles from '../catalog/Form.module.css'
import { useSubmit } from '../catalog/useSubmit'

export interface UnbillBatchProps {
  /** How many sessions the batch releases. */
  sessionCount: number
  onConfirm: () => Promise<unknown>
  onClose: () => void
}

export function UnbillBatch({ sessionCount, onConfirm, onClose }: UnbillBatchProps) {
  const { saving, error, run } = useSubmit()
  return (
    <Dialog title="Un-bill Batch?" onClose={onClose}>
      <div className={formStyles.form}>
        <p className={formStyles.note}>
          {sessionCount === 1 ? 'Its 1 session becomes' : `Its ${sessionCount} sessions become`}{' '}
          unbilled again, and this batch is deleted. Your tracked time isn’t deleted.
        </p>
        {error && (
          <p className={formStyles.error} role="alert">
            {error}
          </p>
        )}
        <div className={formStyles.actions}>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="danger"
            disabled={saving}
            onClick={() => void run(() => onConfirm().then(() => {}))}
          >
            Un-bill Batch
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
