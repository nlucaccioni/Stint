// SPDX-License-Identifier: GPL-3.0-or-later
// New/Edit Project modal (Figma: New Project, with its budget variants). Deleting
// lives in the project's ⋯ menu.
import { useContext, useState, type FormEvent } from 'react'
import {
  canCountEarlierTime,
  formatClock,
  formatMoney,
  NO_BUDGET,
  parseHours,
  parseMoney,
  hasBudget,
  planBudgetEdit,
  toHoursInput,
  toMoneyInput,
  validBudgetTerms,
  weekStartDayToIso,
  type BillingType,
  type Budget,
  type BudgetPeriod,
  type BudgetTerms,
  type OverageMode,
  type Client,
  type Project,
  type ProjectEdits,
} from '@stint/core'
import { Button } from '../components/Button'
import { WeekStartContext } from '../components/DateInput'
import { Dialog } from '../components/Dialog'
import { CheckBox, Checkbox, Field } from '../components/Field'
import { Select } from '../components/Select'
import { capInput } from './budgetFormat'
import styles from '../components/Form.module.css'
import { useSubmit } from '../components/useSubmit'

export type ProjectValues = Required<Omit<ProjectEdits, 'archived' | 'countEarlierTime'>> &
  Pick<ProjectEdits, 'countEarlierTime'>

type BudgetUnit = 'minutes' | 'cents' | 'none'

const BILLING: { value: BillingType; label: string }[] = [
  { value: 'hourly', label: 'Hourly' },
  { value: 'fixed', label: 'Fixed Fee' },
]

const FEE_PERIODS: { value: 'total' | 'month'; label: string }[] = [
  { value: 'total', label: 'One-Off' },
  { value: 'month', label: 'Monthly' },
]

const OVERAGE: { value: OverageMode; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'hourly', label: 'Bill Hourly' },
]

const PERIODS: { value: BudgetPeriod; label: string }[] = [
  { value: 'total', label: 'Never' },
  { value: 'week', label: 'Every Week' },
  { value: 'month', label: 'Every Month' },
]

/** ISO weekdays, 1 = Monday. */
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map(
  (label, i) => ({ value: i + 1, label }),
)

const MONTH_DAYS = Array.from({ length: 28 }, (_, i) => ({
  value: i + 1,
  label: String(i + 1).padStart(2, '0'),
}))

export interface ProjectFormProps {
  client: Client
  /** Omit to create a new project. */
  project?: Project
  /** The project's current budget record, if it has one. */
  budget?: Budget | null
  /** For budget periods: when an edit takes effect. */
  zone: string
  /** The end of the latest month whose overage is billed (billedOverageEnd), or 0. */
  billedUntil: number
  /**
   * Time the current budget counts (all the project's time without one): what
   * switching billing type can carry over to a new one-off budget.
   */
  trackedMs?: number
  /**
   * How much of the project's unbilled time would change to `billable` (ms). When
   * Billable is flipped and there's some, the user is asked whether to move it.
   */
  timeToConvert?: (billable: boolean) => number
  /** `moveTime`: change the project's unbilled time to match Billable too. */
  onSubmit: (values: ProjectValues, moveTime: boolean) => Promise<void>
  onClose: () => void
}

export function ProjectForm({
  client,
  project,
  budget: initial = null,
  zone,
  billedUntil,
  trackedMs = 0,
  timeToConvert,
  onSubmit,
  onClose,
}: ProjectFormProps) {
  const weekStartsOn = useContext(WeekStartContext)
  const [name, setName] = useState(project?.name ?? '')
  const [rate, setRate] = useState(
    project?.hourlyRateCents != null ? toMoneyInput(project.hourlyRateCents, client.currency) : '',
  )
  const [billable, setBillable] = useState(project?.billableByDefault ?? true)

  const [billingType, setBillingType] = useState<BillingType>(project?.billingType ?? 'hourly')

  // Hourly budget. One record holds either kind's terms, so a fixed project's
  // included hours show here as an hours cap if it's switched to hourly.
  const [unit, setUnit] = useState<BudgetUnit>(
    initial?.capMinutes != null ? 'minutes' : initial?.capCents != null ? 'cents' : 'none',
  )
  const [amount, setAmount] = useState(capInput(initial, client.currency))
  const [period, setPeriod] = useState<BudgetPeriod>(initial?.period ?? 'total')
  // Weekly and monthly reset days are kept apart so switching back and forth keeps each.
  const [weekDay, setWeekDay] = useState(
    initial?.period === 'week' ? initial.resetDay : weekStartDayToIso(weekStartsOn),
  )
  const [monthDay, setMonthDay] = useState(initial?.period === 'month' ? initial.resetDay : 1)

  // Fixed fee.
  const [fee, setFee] = useState(
    initial?.feeCents != null ? toMoneyInput(initial.feeCents, client.currency) : '',
  )
  const [feePeriod, setFeePeriod] = useState<'total' | 'month'>(
    initial?.period === 'month' ? 'month' : 'total',
  )
  const [includedHours, setIncludedHours] = useState(
    initial?.capMinutes != null ? toHoursInput(initial.capMinutes) : '',
  )
  const [overage, setOverage] = useState<OverageMode>(initial?.overage ?? 'none')

  const fixed = billingType === 'fixed'
  // "Now" for the history note; the form is open for moments, not across periods.
  const [openedAt] = useState(() => Date.now())
  const offersOverage = feePeriod === 'month' && includedHours.trim() !== ''
  const billsOverage = offersOverage && overage === 'hourly'
  // Unbilled billable time that stops being billed by the hour when the project turns fixed-fee.
  const leavingMs = fixed && project?.billingType === 'hourly' ? (timeToConvert?.(false) ?? 0) : 0
  // Switching billing type to a one-off budget can keep the time tracked so far.
  const [countEarlier, setCountEarlier] = useState(true)
  const { saving, error, run } = useSubmit()
  // Billable was flipped and there's existing time that could follow it.
  const [confirm, setConfirm] = useState<{ values: ProjectValues; ms: number } | null>(null)

  const clientRate =
    client.hourlyRateCents === null
      ? 'Leave empty for no rate (the client has none).'
      : `Leave empty to use client rate. (${formatMoney(client.hourlyRateCents, client.currency)}/hr)`

  // Shown for hourly projects, and for retainers that bill overage.
  const rateField = (
    <Field label={`Hourly Rate (${client.currency})`}>
      <input
        value={rate}
        onChange={(e) => setRate(e.target.value)}
        inputMode="decimal"
        placeholder={clientRate}
      />
    </Field>
  )

  function budget(): BudgetTerms | null {
    if (fixed) {
      const feeCents = parseMoney(fee, client.currency)
      if (feeCents === null) throw new Error('Enter the fee.')
      return {
        capMinutes: parseHours(includedHours),
        capCents: null,
        period: feePeriod,
        resetDay: feePeriod === 'month' ? monthDay : 1,
        feeCents,
        overage: offersOverage ? overage : 'none',
      }
    }
    // An hourly project keeps the fee it had, so switching back to fixed restores it.
    const kept = { feeCents: initial?.feeCents ?? null, overage: initial?.overage ?? 'none' }
    if (unit === 'none') return { ...NO_BUDGET, ...kept }
    const parsed = unit === 'minutes' ? parseHours(amount) : parseMoney(amount, client.currency)
    if (parsed === null) throw new Error('Enter a budget amount, or choose No Budget.')
    return {
      capMinutes: unit === 'minutes' ? parsed : null,
      capCents: unit === 'cents' ? parsed : null,
      period,
      resetDay: period === 'week' ? weekDay : period === 'month' ? monthDay : 1,
      ...kept,
    }
  }

  // The budget as typed, or null while the fields don't parse.
  let next: BudgetTerms | null
  try {
    next = validBudgetTerms(budget(), billingType)
  } catch {
    next = null
  }
  const billingTypeChanged = !!project && billingType !== project.billingType
  // Offer to count the time so far when a switch would start the budget from now.
  const offersEarlier =
    trackedMs > 0 &&
    next !== null &&
    canCountEarlierTime({ current: initial, next, billingType, billingTypeChanged })

  /**
   * When saving would start a new budget record, say from when: earlier periods
   * keep their terms (SPEC.md §6 "History"). Nothing while the fields don't parse.
   */
  function historyNote(): string | null {
    if (!project || !next) return null
    const plan = planBudgetEdit({
      current: initial,
      next,
      billingType,
      billingTypeChanged,
      countEarlierTime: offersEarlier && countEarlier,
      billedUntil,
      now: openedAt,
      zone,
    })
    // A first budget that covers all the project's time needs no explaining.
    if (plan.kind !== 'insert' || plan.startsAt === 0) return null
    const removed = !hasBudget(next, billingType)
    if (plan.startsAt === openedAt) {
      return removed
        ? 'Ends the budget today. Budget History keeps it.'
        : 'Starts a new budget today. Earlier time keeps the old terms.'
    }
    const date = new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      timeZone: zone,
    }).format(plan.startsAt)
    return removed
      ? `Ends the budget from ${date}, the start of this period. Budget History keeps earlier periods.`
      : `Applies from ${date}, the start of this period. Earlier periods keep their terms.`
  }
  const note = historyNote()

  function submit(e: FormEvent) {
    e.preventDefault()
    void run(async () => {
      const values: ProjectValues = {
        name,
        hourlyRateCents: parseMoney(rate, client.currency),
        billableByDefault: billable,
        billingType,
        budget: budget(),
        ...(offersEarlier ? { countEarlierTime: countEarlier } : {}),
      }
      // Billable only matters while hourly (a fixed-fee project's sessions carry no money).
      const ms =
        project && !fixed && billable !== project.billableByDefault
          ? (timeToConvert?.(billable) ?? 0)
          : 0
      if (ms > 0) {
        setConfirm({ values, ms })
        return
      }
      await onSubmit(values, false)
      onClose()
    })
  }

  if (confirm && project) {
    const save = (moveTime: boolean) =>
      void run(async () => {
        await onSubmit(confirm.values, moveTime)
        onClose()
      })
    const time = formatClock(confirm.ms)
    return (
      // Closing goes back to the form, so nothing is saved yet.
      <Dialog title="Change Existing Time?" onClose={() => setConfirm(null)}>
        <div className={styles.form}>
          <p className={styles.note}>
            {billable
              ? `${project.name} has ${time} of non-billable time. Make it billable too?`
              : `Make ${project.name}'s ${time} of unbilled time non-billable too?`}{' '}
            Billed time doesn't change.
          </p>
          {error && (
            <p className={styles.error} role="alert">
              {error}
            </p>
          )}
          <div className={styles.actions}>
            <Button variant="secondary" disabled={saving} onClick={() => save(false)}>
              {billable ? 'Keep Non-Billable' : 'Keep Billable'}
            </Button>
            <Button variant="primary" disabled={saving} onClick={() => save(true)}>
              {billable ? 'Make Billable' : 'Make Non-Billable'}
            </Button>
          </div>
        </div>
      </Dialog>
    )
  }

  return (
    <Dialog title={project ? 'Edit Project' : `New Project for ${client.name}`} onClose={onClose}>
      <form className={styles.form} onSubmit={submit}>
        <Field label="Name">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Project Name"
            autoFocus
            required
          />
        </Field>
        <Field label="Billing">
          <Select value={billingType} options={BILLING} onChange={setBillingType} />
        </Field>

        {fixed ? (
          <>
            <div className={styles.row}>
              <div className={styles.grow}>
                <Field label={`Fee (${client.currency})`}>
                  <input
                    value={fee}
                    onChange={(e) => setFee(e.target.value)}
                    inputMode="decimal"
                    required
                  />
                </Field>
              </div>
              <Field label="Period">
                <Select
                  className={styles.budgetUnit}
                  value={feePeriod}
                  options={FEE_PERIODS}
                  onChange={setFeePeriod}
                />
              </Field>
              {feePeriod === 'month' && (
                <Field label="On Day">
                  <Select
                    className={styles.resetDay}
                    mono
                    value={monthDay}
                    options={MONTH_DAYS}
                    onChange={setMonthDay}
                  />
                </Field>
              )}
            </div>
            <div className={styles.row}>
              <div className={styles.grow}>
                <Field label="Included Hours">
                  <input
                    value={includedHours}
                    onChange={(e) => setIncludedHours(e.target.value)}
                    inputMode="decimal"
                    placeholder="Optional"
                  />
                </Field>
              </div>
              {offersOverage && (
                <Field label="Overage">
                  <Select
                    className={styles.budgetUnit}
                    value={overage}
                    options={OVERAGE}
                    onChange={setOverage}
                  />
                </Field>
              )}
            </div>
            {billsOverage && rateField}
            <p className={styles.fieldHint}>
              {feePeriod === 'total'
                ? 'A one-off fee. Included Hours, if set, shows a budget bar.'
                : billsOverage
                  ? 'A monthly retainer. Time past the included hours each month is billed hourly.'
                  : 'A monthly retainer. Unused hours don’t roll over.'}
            </p>
            {leavingMs > 0 && (
              <p className={styles.note}>
                {formatClock(leavingMs)} of unbilled time will leave Billing. Its sessions aren’t
                changed, so switching back to Hourly brings it back.
              </p>
            )}
          </>
        ) : (
          <>
            <div className={styles.row}>
              <div className={styles.grow}>{rateField}</div>
              <Field label="Billable">
                <CheckBox checked={billable} onChange={setBillable} />
              </Field>
            </div>

            <hr className={styles.divider} />

            <div className={styles.row}>
              <Field label="Budget">
                <Select
                  className={styles.budgetUnit}
                  value={unit}
                  options={[
                    { value: 'none', label: 'No Budget' },
                    { value: 'minutes', label: 'Hours' },
                    { value: 'cents', label: 'Amount' },
                  ]}
                  onChange={setUnit}
                />
              </Field>
              {unit !== 'none' && (
                <div className={styles.grow}>
                  <Field label={unit === 'minutes' ? 'Hours' : `Amount (${client.currency})`}>
                    <input
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      inputMode="decimal"
                      required
                    />
                  </Field>
                </div>
              )}
            </div>
            {unit !== 'none' && (
              <div className={styles.row}>
                <div className={styles.grow}>
                  <Field label="Resets">
                    <Select value={period} options={PERIODS} onChange={setPeriod} />
                  </Field>
                </div>
                {period === 'week' && (
                  <Field label="On Day">
                    <Select
                      className={styles.resetDay}
                      mono
                      value={weekDay}
                      options={WEEKDAYS}
                      onChange={setWeekDay}
                    />
                  </Field>
                )}
                {period === 'month' && (
                  <Field label="On Day">
                    <Select
                      className={styles.resetDay}
                      mono
                      value={monthDay}
                      options={MONTH_DAYS}
                      onChange={setMonthDay}
                    />
                  </Field>
                )}
              </div>
            )}
            {/* Spans both columns, under Resets and On Day, as in the design. */}
            {unit !== 'none' && (
              <p className={styles.fieldHint}>
                {period === 'total'
                  ? 'Fixed cap for the whole project.'
                  : 'A rolling cap. Counts time in the current period.'}
              </p>
            )}
          </>
        )}

        {offersEarlier && (
          <Checkbox
            label={`Count the ${formatClock(trackedMs)} already tracked toward this budget`}
            checked={countEarlier}
            onChange={(e) => setCountEarlier(e.target.checked)}
          />
        )}
        {note && <p className={styles.note}>{note}</p>}

        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        <div className={styles.actions}>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {project ? 'Save' : 'Add Project'}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
