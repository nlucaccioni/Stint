// SPDX-License-Identifier: GPL-3.0-or-later
// Retainer overage in Billing (SPEC.md §6 "Overage in Billing"): a finished
// month's overage is billed as one line, and billing it locks the whole month.
import type { ReactNode } from 'react'
import {
  formatClock,
  type HourlyBilling,
  type OverageMonth,
  type Project,
  type Session,
  unlockedTogether,
} from '@stint/core'
import styles from './BillingView.module.css'

/** What the Billing dialogs need to offer and show overage months. */
export interface OverageContext {
  /** Finished months with unbilled overage. */
  months: readonly OverageMonth[]
  /** Every session (a month's sessions include ones not otherwise billable). */
  sessions: readonly Session[]
  hourly: HourlyBilling
}

/** "November", or "November 2025" outside the current year. */
export function monthName(start: number, zone: string, now: number): string {
  const year = (ms: number) =>
    new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: zone }).format(ms)
  return new Intl.DateTimeFormat(undefined, {
    month: 'long',
    ...(year(start) === year(now) ? {} : { year: 'numeric' }),
    timeZone: zone,
  }).format(start)
}

/** "November", "October and November", "September, October and November". */
export function monthNames(starts: readonly number[], zone: string, now: number): string {
  const names = [...starts].sort((a, b) => a - b).map((s) => monthName(s, zone, now))
  return names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** The months a session billed as overage was billed with (its months on the retainer). */
export function sessionMonths(session: Session, hourly: HourlyBilling): number[] {
  return (hourly.months.get(session.id) ?? []).map((m) => m.start)
}

/**
 * What unlocking a session billed as overage says (SPEC.md §6): the whole month
 * unlocks with it. `figures` gives the overage leaving the batch ("2:05 · $135.42")
 * from the months that unlock.
 */
export function overageUnlockNote(input: {
  session: Session
  batchSessions: readonly Session[]
  hourly: HourlyBilling
  projectName: string
  zone: string
  now: number
  figures?: (starts: ReadonlySet<number>) => string
}): string {
  const { session, hourly } = input
  const released = unlockedTogether(session, input.batchSessions, hourly)
  const starts = new Set(released.flatMap((s) => sessionMonths(s, hourly)))
  const names = monthNames([...starts], input.zone, input.now)
  const which =
    released.length === 1
      ? 'this session'
      : `all ${released.length} ${names} sessions on ${input.projectName}`
  const overage = input.figures
    ? `${names}’s overage (${input.figures(starts)})`
    : `${names}’s overage`
  return `Unlocking this session unlocks ${which} and takes ${overage} out of this batch.`
}

/** "November Overage" */
export function overageLabel(start: number, zone: string, now: number): string {
  return `${monthName(start, zone, now)} Overage`
}

/** True when the month's last day is in `range` (the Bill dialog's dates). */
export function monthInRange(month: OverageMonth, range: { start: number; end: number }) {
  const lastMoment = month.range.end - 1
  return lastMoment >= range.start && lastMoment < range.end
}

/** What billing a month locks, said before it's billed. */
export function lockNotice(month: OverageMonth, projectName: string, zone: string, now: number) {
  const name = monthName(month.range.start, zone, now)
  const count = month.sessionIds.length
  const sessions = count === 1 ? 'its 1 session' : `all ${count} sessions`
  return (
    `Billing ${name}’s overage locks ${sessions} on ${projectName} in ${name} ` +
    `(${formatClock(month.trackedMs)}), including time within the included hours, so the ` +
    'overage can’t change after it’s billed.'
  )
}

/** A month's overage in a session list: label, project, how many sessions, overage time. */
export function OverageLine(props: {
  month: OverageMonth
  project: Project | undefined
  zone: string
  now: number
  before?: ReactNode
  /** Shown under the row, e.g. the lock notice when it's ticked. */
  notice?: ReactNode
  onPointerEnter?: () => void
}) {
  const { month } = props
  const count = month.sessionIds.length
  return (
    <li
      className={`${styles.sessionRow} ${styles.overageRow}`}
      onPointerEnter={props.onPointerEnter}
    >
      {props.before}
      <span className={styles.overageWhat}>
        {overageLabel(month.range.start, props.zone, props.now)}
        <span className={styles.muted}>
          {' '}
          · {props.project?.name ?? 'Unknown Project'} · {count}{' '}
          {count === 1 ? 'session' : 'sessions'}
        </span>
      </span>
      <span className={styles.num}>{formatClock(month.ms)}</span>
      {props.notice && <p className={styles.lockNotice}>{props.notice}</p>}
    </li>
  )
}
