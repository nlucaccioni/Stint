// SPDX-License-Identifier: GPL-3.0-or-later
// Budget History, from a project's ⋯ menu (SPEC.md §6 "History"): how each period
// of a rolling budget went, or each one-off budget (every restart), newest first.
import { useMemo, useState } from 'react'
import {
  budgetHistory,
  formatHoursMinutes,
  formatMoney,
  overageSplit,
  toLocalParts,
  type BudgetUsage,
  type BudgetUsageInput,
  type RecentPeriods,
} from '@stint/core'
import { Button } from '../components/Button'
import { Dialog } from '../components/Dialog'
import { Tag } from '../components/Tag'
import { capText, overageText } from './budgetFormat'
import formStyles from '../components/Form.module.css'
import styles from './BudgetHistory.module.css'

export interface BudgetHistoryProps extends Omit<BudgetUsageInput, 'now'> {
  onClose: () => void
}

export function BudgetHistory({ onClose, ...input }: BudgetHistoryProps) {
  const { project, client, budgets, sessions, zone } = input
  // Measured once, as of opening: only the current row would change while it's open.
  const [openedAt] = useState(() => Date.now())
  const { rows, recent, statuses } = useMemo(() => {
    const history = budgetHistory({ project, client, budgets, sessions, zone, now: openedAt })
    const own = sessions.filter((s) => s.projectId === project.id)
    return { ...history, statuses: history.rows.map((row) => overageStatus(row, own, openedAt)) }
  }, [project, client, budgets, sessions, zone, openedAt])
  const currency = client.currency
  const fixed = project.billingType === 'fixed'
  const showOverage = rows.some((r) => r.overage !== null)
  const showFee = fixed && rows.some((r) => r.budget.feeCents !== null)
  const dates = dateLabeler(zone, openedAt)

  return (
    <Dialog title={`Budget History: ${input.project.name}`} onClose={onClose} wide>
      <div className={formStyles.form}>
        {recent && <p className={formStyles.note}>{summaryLine(recent, currency)}</p>}
        {rows.length === 0 ? (
          <p className={formStyles.note}>No budget history yet.</p>
        ) : (
          <div className={styles.scroll}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">Dates</th>
                  <th scope="col" className={styles.num}>
                    Used
                  </th>
                  <th scope="col" className={styles.num}>
                    Budget
                  </th>
                  <th scope="col" className={styles.num}>
                    Over/Under
                  </th>
                  {showOverage && (
                    <th scope="col" className={styles.num}>
                      Overage
                    </th>
                  )}
                  {showFee && (
                    <th scope="col" className={styles.num}>
                      Fee
                    </th>
                  )}
                  {fixed && (
                    <th scope="col" className={styles.num}>
                      Effective Rate
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, i) => (
                  <tr key={`${row.budget.id}:${row.range.start}`}>
                    <th scope="row">
                      <span className={styles.dates}>
                        {dates(row)}
                        {row.inProgress && <Tag>In Progress</Tag>}
                      </span>
                    </th>
                    <td className={styles.num}>{used(row, currency)}</td>
                    <td className={styles.num}>{row.cap ? capText(row.cap, currency) : '—'}</td>
                    <td className={styles.num} data-over={overBy(row) > 0 || undefined}>
                      {overUnder(row, currency)}
                    </td>
                    {showOverage && (
                      <td className={styles.num}>
                        <span className={styles.withTag}>
                          {row.overage === null
                            ? '—'
                            : row.overage.ms === 0
                              ? '0:00'
                              : overageText(row.overage, currency)}
                          {statuses[i] && <Tag>{statuses[i]}</Tag>}
                        </span>
                      </td>
                    )}
                    {showFee && (
                      <td className={styles.num}>
                        {row.budget.feeCents === null
                          ? '—'
                          : formatMoney(row.budget.feeCents, currency)}
                      </td>
                    )}
                    {fixed && (
                      <td className={styles.num}>
                        {row.effectiveRateCents === null
                          ? '—'
                          : `${formatMoney(row.effectiveRateCents, currency)}/hr`}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className={formStyles.actions}>
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

/**
 * A finished month's overage: Billed, Unbilled, or how much is still unbilled
 * when time was added after billing (SPEC.md §6 "Overage in Billing").
 */
function overageStatus(
  row: BudgetUsage,
  /** The project's sessions. */
  sessions: BudgetUsageInput['sessions'],
  now: number,
): string | null {
  if (row.inProgress || !row.overage || row.overage.ms === 0 || row.budget.capMinutes === null) {
    return null
  }
  const { billedMs, unbilledMs } = overageSplit({
    sessions,
    range: row.range,
    capMinutes: row.budget.capMinutes,
    overageMs: row.overage.ms,
    now,
  })
  return unbilledMs === 0
    ? 'Billed'
    : billedMs === 0
      ? 'Unbilled'
      : `${formatHoursMinutes(unbilledMs)} Unbilled`
}

/** "Averaging 22:40 of 20hr over the last 6 months, over in 4 of 6." */
function summaryLine(recent: RecentPeriods, currency: string): string {
  const amount = (n: number) =>
    recent.unit === 'minutes'
      ? formatHoursMinutes(n * 60_000)
      : formatMoney(Math.round(n), currency)
  const of =
    recent.cap === null ? '' : ` of ${capText({ unit: recent.unit, amount: recent.cap }, currency)}`
  const kind = recent.period ?? 'period'
  const span = recent.count === 1 ? `the last ${kind}` : `the last ${recent.count} ${kind}s`
  return `Averaging ${amount(recent.averageUsed)}${of} over ${span}, over in ${recent.overCount} of ${recent.count}.`
}

function used(row: BudgetUsage, currency: string): string {
  if (row.cap?.unit === 'cents')
    return row.used === null ? 'No rate' : formatMoney(row.used, currency)
  return formatHoursMinutes(row.spentMs)
}

/** How far over the cap, in the cap's unit (negative = under); 0 without a cap. */
function overBy(row: BudgetUsage): number {
  if (!row.cap || row.used === null) return 0
  return row.used - row.cap.amount
}

/** "+4:30" over, "−1:50" under. */
function overUnder(row: BudgetUsage, currency: string): string {
  if (!row.cap || row.used === null) return '—'
  const diff = overBy(row)
  const sign = diff > 0 ? '+' : diff < 0 ? '−' : ''
  const size =
    row.cap.unit === 'minutes'
      ? formatHoursMinutes(Math.abs(diff) * 60_000)
      : formatMoney(Math.abs(diff), currency)
  return sign + size
}

/**
 * Labels a row's dates in `zone`: "Nov 1 – 30", "Oct 15 – Nov 14", "Since Jun 3",
 * with the year when it isn't this year's.
 */
function dateLabeler(zone: string, now: number): (row: BudgetUsage) => string {
  const short = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    timeZone: zone,
  })
  const long = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: zone,
  })
  const ymd = (ms: number) => toLocalParts(ms, zone).date // "2026-11-30"
  const thisYear = ymd(now).slice(0, 4)
  const label = (ms: number) => (ymd(ms).startsWith(thisYear) ? short : long).format(ms)
  return (row) => {
    const { start, end } = row.range
    if (end === Infinity) return `Since ${label(start)}`
    const first = ymd(start)
    const last = ymd(end - 1)
    if (first.slice(0, 7) !== last.slice(0, 7)) return `${label(start)} – ${label(end - 1)}`
    const year = last.startsWith(thisYear) ? '' : `, ${last.slice(0, 4)}`
    return `${short.format(start)} – ${Number(last.slice(8))}${year}`
  }
}
