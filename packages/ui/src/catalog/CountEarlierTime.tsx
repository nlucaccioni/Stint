// SPDX-License-Identifier: GPL-3.0-or-later
// Count Earlier Time, from a project's ⋯ menu (SPEC.md §6 "History"): a one-off
// budget counts the time tracked before it started, toward the one-off budget
// before it, and that earlier budget is removed.
import { formatClock, type EarlierTime } from '@stint/core'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { formatDay } from '../components/dates'

export interface CountEarlierTimeProps {
  earlier: EarlierTime
  zone: string
  onConfirm: () => Promise<unknown>
  onClose: () => void
}

export function CountEarlierTime({ earlier, zone, onConfirm, onClose }: CountEarlierTimeProps) {
  return (
    <ConfirmDialog
      title="Count Earlier Time?"
      confirmLabel="Count Earlier Time"
      onConfirm={async () => {
        await onConfirm()
        onClose()
      }}
      onClose={onClose}
    >
      The {formatClock(earlier.ms)} tracked since {formatDay(earlier.since, zone)} counts toward
      this budget.
      {earlier.removesBudget && ' The earlier budget is removed from Budget History.'} Your tracked
      time doesn’t change.
    </ConfirmDialog>
  )
}
