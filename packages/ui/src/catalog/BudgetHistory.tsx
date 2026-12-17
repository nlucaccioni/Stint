// SPDX-License-Identifier: GPL-3.0-or-later
// Budget History, from a project's ⋯ menu (SPEC.md §6 "History"): how each period
// of a rolling budget went, or each one-off budget (every restart), newest first.
import {
  budgetHistory,
  formatHoursMinutes,
  formatMoney,
  toHoursInput,
  type BudgetCap,
  type BudgetUsage,
  type BudgetUsageInput,
  type RecentPeriods,
} from '@stint/core'
import { Button } from '../components/Button'
import { Dialog } from '../components/Dialog'
import { Tag } from '../components/Tag'
import formStyles from './Form.module.css'
import styles from './BudgetHistory.module.css'

export interface BudgetHistoryProps extends BudgetUsageInput {
  onClose: () => void
}

export function BudgetHistory({ onClose, ...input }: BudgetHistoryProps) {
  const { rows, recent } = budgetHistory(input)
  const currency = input.client.currency
  const fixed = input.project.billingType === 'fixed'
  const showOverage = rows.some((r) => r.overage !== null)
  const showFee = fixed && rows.some((r) => r.budget.feeCents !== null)
  const thisYear = new Date(input.now).getFullYear()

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
                {rows.map((row) => (
                  <tr key={`${row.budget.id}:${row.range.start}`}>
                    <th scope="row">
                      <span className={styles.dates}>
                        {dates(row, thisYear)}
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
                        {row.overage === null
                          ? '—'
                          : row.overage.ms === 0
                            ? '0:00'
                            : `${formatHoursMinutes(row.overage.ms)} · ${
                                row.overage.cents === null
                                  ? 'No rate'
                                  : formatMoney(row.overage.cents, currency)
                              }`}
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

function capText(cap: BudgetCap, currency: string): string {
  return cap.unit === 'minutes'
    ? `${toHoursInput(cap.amount)}hr`
    : formatMoney(cap.amount, currency)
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
      ? formatHoursMinutes(Math.abs(row.spentMs - row.cap.amount * 60_000))
      : formatMoney(Math.abs(diff), currency)
  return sign + size
}

/** "Nov 1 – 30", "Oct 15 – Nov 14", "Since Jun 3"; the year when it isn't this year's. */
function dates(row: BudgetUsage, thisYear: number): string {
  const start = new Date(row.range.start)
  if (row.range.end === Infinity) return `Since ${day(start, thisYear)}`
  const last = new Date(row.range.end - 1)
  const sameMonth =
    start.getMonth() === last.getMonth() && start.getFullYear() === last.getFullYear()
  const end = sameMonth
    ? String(last.getDate()) + (last.getFullYear() === thisYear ? '' : `, ${last.getFullYear()}`)
    : day(last, thisYear)
  return `${day(start, thisYear, sameMonth)} – ${end}`
}

function day(d: Date, thisYear: number, dropYear = false): string {
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: d.getFullYear() === thisYear || dropYear ? undefined : 'numeric',
  }).format(d)
}
