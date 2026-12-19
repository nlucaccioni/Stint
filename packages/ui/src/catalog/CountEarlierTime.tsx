// SPDX-License-Identifier: GPL-3.0-or-later
// Count Earlier Time, from a project's ⋯ menu (SPEC.md §6 "History"): a one-off
// budget counts the time tracked before it started, toward the one-off budget
// before it, and that earlier budget is removed.
import { formatClock } from '@stint/core'
import { Button } from '../components/Button'
import { Dialog } from '../components/Dialog'
import styles from './Form.module.css'
import { useSubmit } from './useSubmit'

/** The time a project's budget would take on. */
export interface EarlierTime {
  ms: number
  /** When the first of it was tracked. */
  since: number
  /** True when an earlier one-off budget is removed. */
  removesBudget: boolean
}

export interface CountEarlierTimeProps {
  earlier: EarlierTime
  zone: string
  onConfirm: () => Promise<unknown>
  onClose: () => void
}

export function CountEarlierTime({ earlier, zone, onConfirm, onClose }: CountEarlierTimeProps) {
  const { saving, error, run } = useSubmit()
  const since = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: zone,
  }).format(earlier.since)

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
