// SPDX-License-Identifier: GPL-3.0-or-later
// Count Earlier Time, from a project's ⋯ menu (SPEC.md §6 "History"): a one-off
// budget counts the time tracked before it started, toward the one-off budget
// before it, and that earlier budget is removed.
import { formatClock, type EarlierTime } from '@stint/core'
import { formatDay } from '../billing/format'
import { Button } from '../components/Button'
import { Dialog } from '../components/Dialog'
import styles from '../components/Form.module.css'
import { useSubmit } from '../components/useSubmit'

export interface CountEarlierTimeProps {
  earlier: EarlierTime
  zone: string
  onConfirm: () => Promise<unknown>
  onClose: () => void
}

export function CountEarlierTime({ earlier, zone, onConfirm, onClose }: CountEarlierTimeProps) {
  const { saving, error, run } = useSubmit()
  const since = formatDay(earlier.since, zone)

  return (
    <Dialog title="Count Earlier Time?" onClose={onClose}>
      <div className={styles.form}>
        <p className={styles.note}>
          The {formatClock(earlier.ms)} tracked since {since} counts toward this budget.
          {earlier.removesBudget && ' The earlier budget is removed from Budget History.'} Your
          tracked time doesn’t change.
        </p>
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        <div className={styles.actions}>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={saving}
            onClick={() =>
              void run(async () => {
                await onConfirm()
                onClose()
              })
            }
          >
            Count Earlier Time
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
