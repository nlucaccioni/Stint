// SPDX-License-Identifier: GPL-3.0-or-later
// Project budgets and fixed fees (SPEC.md §6 "Budgets" and "Fixed-fee projects").
// A budget is an optional cap in hours or money, for the whole stretch or rolling
// weekly/monthly; a fixed-fee project's fee lives on the same record. Records
// are kept as a history (SPEC.md §5 Budget). Usage is always derived from
// sessions; Stint never enforces the cap.
import { addMonths, setDate, startOfMonth } from 'date-fns'
import { tz } from '@date-fns/tz'
import { StintError } from './errors'
import { isLocked } from './billing'
import { effectiveRate, exactAmountCents, MS_PER_HOUR } from './rates'
import { clippedDuration, weekRange, type WeekStartDay } from './time'
import type { BillingType, Budget, BudgetTerms, Client, Project, Session, TimeRange } from './types'

const MAX_MINUTES = 100_000 * 60 // 100,000 hours
const MAX_CENTS = 10_000_000_000 // 100 million in major units

/** No cap and no fee: what removing a budget saves. */
export const NO_BUDGET: BudgetTerms = {
  capMinutes: null,
  capCents: null,
  period: 'total',
  resetDay: 1,
  feeCents: null,
  overage: 'none',
}

/** Validates budget terms for a project of `billingType`. null = no budget (NO_BUDGET). */
export function validBudgetTerms(terms: BudgetTerms | null, billingType: BillingType): BudgetTerms {
  if (terms === null) {
    if (billingType === 'fixed') throw new StintError('invalid-budget', 'Enter the fee.')
    return NO_BUDGET
  }
  if (terms.capMinutes !== null && terms.capCents !== null) {
    throw new StintError('invalid-budget', 'A budget is in hours or money, not both.')
  }
  validAmount(terms.capMinutes, MAX_MINUTES, 'Budget must be a positive amount.')
  validAmount(terms.capCents, MAX_CENTS, 'Budget must be a positive amount.')
  if (!['total', 'week', 'month'].includes(terms.period)) {
    throw new StintError('invalid-budget', 'Unknown budget period.')
  }
  const resetDay = terms.period === 'total' ? 1 : terms.resetDay
  const maxDay = terms.period === 'week' ? 7 : 28
  if (!Number.isInteger(resetDay) || resetDay < 1 || resetDay > maxDay) {
    throw new StintError(
      'invalid-budget',
      terms.period === 'week'
        ? 'Reset day must be a weekday.'
        : 'Reset day must be between 1 and 28.',
    )
  }

  validAmount(terms.feeCents, MAX_CENTS, 'Fee must be a positive amount.')
  if (!['none', 'hourly'].includes(terms.overage)) {
    throw new StintError('invalid-budget', 'Unknown overage setting.')
  }
  // An hourly project keeps a fee it had (ignored while hourly), so switching back restores it.
  if (billingType === 'hourly') return budgetTerms({ ...terms, resetDay })

  if (terms.feeCents === null) throw new StintError('invalid-budget', 'Enter the fee.')
  if (terms.capCents !== null) {
    throw new StintError('invalid-budget', 'A fixed-fee project’s budget is in hours.')
  }
  if (terms.period === 'week') {
    throw new StintError('invalid-budget', 'A fixed fee is one-off or monthly.')
  }
  const overage = terms.period === 'month' && terms.capMinutes !== null ? terms.overage : 'none'
  return budgetTerms({ ...terms, resetDay, overage })
}

/** The fields that make up a budget's terms (the rest of a record is identity and sync). */
const TERM_KEYS = [
  'capMinutes',
  'capCents',
  'period',
  'resetDay',
  'feeCents',
  'overage',
] as const satisfies readonly (keyof BudgetTerms)[]

/** Just the terms, without a record's other fields (id, startsAt, sync fields). */
export function budgetTerms(t: BudgetTerms): BudgetTerms {
  return Object.fromEntries(TERM_KEYS.map((k) => [k, t[k]])) as unknown as BudgetTerms
}

function sameTerms(a: BudgetTerms, b: BudgetTerms): boolean {
  return TERM_KEYS.every((k) => a[k] === b[k])
}

/**
 * True when the terms give the project a budget to measure: a cap, or a fixed-fee
 * project's fee. (An hourly project may keep a dormant fee; that alone isn't one.)
 */
export function hasBudget(terms: BudgetTerms, billingType: BillingType): boolean {
  return (
    terms.capMinutes !== null ||
    (billingType === 'fixed' ? terms.feeCents !== null : terms.capCents !== null)
  )
}

function validAmount(value: number | null, max: number, message: string): void {
  if (value === null) return
  if (!Number.isInteger(value) || value <= 0 || value > max) {
    throw new StintError('invalid-budget', message)
  }
}

/** True when the terms hold nothing: no cap and no fee. */
export function isEmptyBudget(terms: BudgetTerms): boolean {
  return terms.capMinutes === null && terms.capCents === null && terms.feeCents === null
}

/** A money cap needs a rate to measure against; call when a budget is set. */
export function assertBudgetHasRate(
  terms: BudgetTerms,
  project: Pick<Project, 'hourlyRateCents'>,
  client: Pick<Client, 'hourlyRateCents' | 'currency'>,
): void {
  if (terms.capCents !== null && effectiveRate(project, client) === null) {
    throw new StintError(
      'invalid-budget',
      'A money budget needs an hourly rate on the project or client.',
    )
  }
}

/** The project's budget records in effect order (oldest first), deleted ones skipped. */
export function projectBudgets(budgets: readonly Budget[], projectId: string): Budget[] {
  return budgets
    .filter((b) => b.projectId === projectId && b.deletedAt === null)
    .sort((a, b) => a.startsAt - b.startsAt || a.createdAt - b.createdAt)
}

/** The record in effect at `at` (the latest that has started), or null. */
export function budgetAt(budgets: readonly Budget[], projectId: string, at: number): Budget | null {
  let found: Budget | null = null
  for (const b of projectBudgets(budgets, projectId)) {
    if (b.startsAt <= at) found = b
  }
  return found
}

/** ISO weekday (1 = Monday … 7 = Sunday) → date-fns weekday (0 = Sunday … 6). */
export function isoToWeekStartDay(isoDay: number): WeekStartDay {
  return (isoDay % 7) as WeekStartDay
}

/** date-fns weekday (0 = Sunday … 6) → ISO weekday (1 = Monday … 7 = Sunday). */
export function weekStartDayToIso(day: WeekStartDay): number {
  return day === 0 ? 7 : day
}

/**
 * The time a budget covers at `now`: for `total`, from its start on; otherwise
 * the local week starting on the reset weekday, or the month starting on the reset day.
 */
export function budgetRange(
  budget: Pick<Budget, 'period' | 'resetDay' | 'startsAt'>,
  now: number,
  zone: string,
): TimeRange {
  switch (budget.period) {
    case 'total':
      return { start: budget.startsAt, end: Infinity }
    case 'week':
      return weekRange(now, zone, isoToWeekStartDay(budget.resetDay))
    case 'month': {
      const opts = { in: tz(zone) }
      const resetThisMonth = setDate(startOfMonth(now, opts), budget.resetDay, opts)
      const start =
        resetThisMonth.getTime() <= now ? resetThisMonth : addMonths(resetThisMonth, -1, opts)
      return { start: start.getTime(), end: addMonths(start, 1, opts).getTime() }
    }
  }
}

/**
 * The stretch of budget time that `t` falls in, given a project's records in
 * order (projectBudgets): the record in effect and its period around `t`, clipped
 * to the record's start and the next record's. Before the first record, `record`
 * is null and the range runs to the first record. Budget History, the budget bar
 * and retainer overage all walk time with this, so they always agree.
 */
export function budgetPeriodAt(
  records: readonly Budget[],
  t: number,
  zone: string,
): { record: Budget | null; range: TimeRange } {
  const index = records.findLastIndex((b) => b.startsAt <= t)
  const nextStart = records[index + 1]?.startsAt ?? Infinity
  if (index === -1) return { record: null, range: { start: t, end: nextStart } }
  const record = records[index]!
  const period = budgetRange(record, t, zone)
  return {
    record,
    range: { start: Math.max(period.start, record.startsAt), end: Math.min(period.end, nextStart) },
  }
}

/** How saving new terms changes a project's budget records (SPEC.md §6 "History"). */
export type BudgetEdit =
  /** Nothing to save. */
  | { kind: 'none' }
  /** Change the current record. */
  | { kind: 'update' }
  /** Start a new record at `startsAt`; earlier time keeps the current record's terms. */
  | { kind: 'insert'; startsAt: number }

export interface BudgetEditInput {
  /** The project's current record, if any. */
  current: Budget | null
  /** The terms being saved, already validated (validBudgetTerms). */
  next: BudgetTerms
  /** The project's billing type after the save. */
  billingType: BillingType
  /** True when the save also switches the project between hourly and fixed-fee. */
  billingTypeChanged: boolean
  /**
   * With a billing type change to a one-off budget: count the time already
   * tracked toward it, instead of starting the budget from now.
   */
  countEarlierTime?: boolean
  /** The end of the latest month whose overage is billed (billedOverageEnd), or 0. */
  billedUntil: number
  now: number
  zone: string
}

/**
 * Where saved budget terms take effect:
 * - A rolling budget's new cap, fee or overage applies from the start of the
 *   current period (updating the current record if it already starts there).
 * - A new reset day, period (one-off ↔ rolling) or billing type starts a new
 *   record: at the current period's start for a rolling budget, now for `total`.
 * - A project's first budget covers all its time, unless the billing type changes too.
 * - Editing a `total` budget updates it; removing any budget starts an empty
 *   record (from the period's start, or now for `total`), so history stays.
 */
export function planBudgetEdit(input: BudgetEditInput): BudgetEdit {
  const { current, next, billingType, now, zone } = input
  // Where a new record would start under these terms: the current period's start, or now.
  const periodStart = (t: BudgetTerms) =>
    t.period === 'total' ? now : budgetRange({ ...t, startsAt: 0 }, now, zone).start
  if (keepsEarlierTime(input)) return current ? { kind: 'update' } : { kind: 'insert', startsAt: 0 }
  if (!current) {
    if (!hasBudget(next, billingType)) return { kind: 'none' }
    // A first budget covers all the project's time, unless it comes with a new
    // billing type: then the fee counts from now, not the hourly time before it.
    return { kind: 'insert', startsAt: input.billingTypeChanged ? periodStart(next) : 0 }
  }
  if (sameTerms(current, next) && !input.billingTypeChanged) return { kind: 'none' }
  const startsAt = !hasBudget(next, billingType)
    ? periodStart(current) // removed
    : input.billingTypeChanged ||
        current.period !== next.period ||
        (next.period !== 'total' && current.resetDay !== next.resetDay)
      ? periodStart(next)
      : next.period === 'total'
        ? null // a one-off budget is edited in place
        : periodStart(current)
  // Never inside a month whose overage is billed, so what was billed can't change.
  const from = startsAt === null ? null : Math.max(startsAt, input.billedUntil)
  // A record that already starts there (or later) is the one to change.
  if (from === null || from <= current.startsAt) return { kind: 'update' }
  return { kind: 'insert', startsAt: from }
}

/**
 * True when a billing type change can count the time already tracked toward
 * the new one-off budget (the project form offers it): the budget in effect,
 * if any, is a one-off one too, so its start can simply stay.
 */
export function canCountEarlierTime(
  input: Pick<BudgetEditInput, 'current' | 'next' | 'billingType' | 'billingTypeChanged'>,
): boolean {
  const { current, next } = input
  return (
    input.billingTypeChanged &&
    next.period === 'total' &&
    hasBudget(next, input.billingType) &&
    (current === null || (current.period === 'total' && !isEmptyBudget(current)))
  )
}

function keepsEarlierTime(input: BudgetEditInput): boolean {
  return input.countEarlierTime === true && canCountEarlierTime(input)
}

/**
 * Count Earlier Time (SPEC.md §6 "History"): the one-off budget in effect and
 * where it would count from instead, the start of the one-off budget before it
 * (removed, since its time moves to this one), or the project's first time when
 * there's none. Null when it doesn't apply: a rolling budget, no budget, one
 * that already covers all time, or one that follows a rolling or ended budget.
 * `records` are the project's (projectBudgets).
 */
export function earlierTimeMerge(
  records: readonly Budget[],
  billingType: BillingType,
  now: number,
): { current: Budget; previous: Budget | null; from: number } | null {
  const i = records.findLastIndex((b) => b.startsAt <= now)
  const current = records[i]
  if (!current || current.period !== 'total' || !hasBudget(current, billingType)) return null
  if (current.startsAt === 0) return null
  const previous = records[i - 1] ?? null
  if (previous && (previous.period !== 'total' || isEmptyBudget(previous))) return null
  return { current, previous, from: previous?.startsAt ?? 0 }
}

/** What Count Earlier Time would add to a project's one-off budget. */
export interface EarlierTime {
  ms: number
  /** When the first of it was tracked. */
  since: number
  /** True when an earlier one-off budget is removed. */
  removesBudget: boolean
}

/**
 * The time Count Earlier Time would add (see earlierTimeMerge), or null when it
 * doesn't apply or there's none. `records` and `sessions` are the project's.
 */
export function earlierTime(
  records: readonly Budget[],
  sessions: readonly Session[],
  billingType: BillingType,
  now: number,
): EarlierTime | null {
  const merge = earlierTimeMerge(records, billingType, now)
  if (!merge) return null
  const range = { start: merge.from, end: merge.current.startsAt }
  let ms = 0
  let since = Infinity
  for (const s of sessions) {
    const part = clippedDuration(s, range, now)
    if (part === 0) continue
    ms += part
    since = Math.min(since, Math.max(s.startedAt, range.start))
  }
  return ms > 0 ? { ms, since, removesBudget: merge.previous !== null } : null
}

/**
 * The time a project's current budget counts so far, all its time without one:
 * what a billing type switch can carry over (canCountEarlierTime). `records` and
 * `sessions` are the project's.
 */
export function timeInCurrentBudget(
  records: readonly Budget[],
  sessions: readonly Session[],
  now: number,
): number {
  const start = records.findLast((b) => b.startsAt <= now)?.startsAt ?? 0
  const range = { start, end: now }
  return sessions.reduce((ms, s) => ms + clippedDuration(s, range, now), 0)
}

/** True when the terms describe a retainer that charges hourly past its included hours. */

export function retainerOverage(terms: BudgetTerms): terms is BudgetTerms & { capMinutes: number } {
  return terms.period === 'month' && terms.capMinutes !== null && terms.overage === 'hourly'
}

/** True when a fixed-fee project's budget charges overage (an hourly project's never does). */
export function chargesOverage(
  project: Pick<Project, 'billingType'>,
  budget: BudgetTerms,
): budget is BudgetTerms & { capMinutes: number } {
  return project.billingType === 'fixed' && retainerOverage(budget)
}

export interface BudgetCap {
  unit: 'minutes' | 'cents'
  amount: number
}

export interface Overage {
  /** Actual time past the included hours. */
  ms: number
  /** ms × the hourly rate (exact, like Totals); null when there's no rate. */
  cents: number | null
}

export interface BudgetUsage {
  budget: Budget
  billingType: BillingType
  /**
   * The stretch being measured: a period, or since a `total` budget started.
   * Clipped to the record's own start, and to the next record's for past ones.
   */
  range: TimeRange
  /** True for the stretch that includes now (the current period). */
  inProgress: boolean
  /** All of the project's time in `range` (a money cap counts only the billable part). */
  spentMs: number
  /** The cap that applies to this project, if any. */
  cap: BudgetCap | null
  /** Used so far, in the cap's unit; null without a cap, or a money cap with no rate. */
  used: number | null
  /** used / cap (1 = exactly at the cap, above 1 = over); null when `used` is. */
  fraction: number | null
  /** Retainer overage this period; null unless the retainer charges for it. */
  overage: Overage | null
  /** Fixed fee only: (fee + overage) per hour of time spent, in cents. null until there's time. */
  effectiveRateCents: number | null
}

export interface BudgetUsageInput {
  project: Project
  client: Client
  /** Any budget records; this project's are used. */
  budgets: readonly Budget[]
  /** Any sessions; only this project's non-deleted ones count. */
  sessions: readonly Session[]
  now: number
  zone: string
}

/**
 * How the project's current budget stands, or null when nothing applies to it:
 * no budget, or (on an hourly project) one without a cap. The current row of
 * budgetHistory, measured the same way.
 */
export function budgetUsage(input: BudgetUsageInput): BudgetUsage | null {
  const records = projectBudgets(input.budgets, input.project.id)
  const { record, range } = budgetPeriodAt(records, input.now, input.zone)
  return record && measure(input, projectSessions(input), record, range, true)
}

export interface BudgetHistory {
  /** Newest first: one row per period of a rolling budget, one per `total` budget. */
  rows: BudgetUsage[]
  /** The last complete rolling periods with a cap (up to 6), for the summary line. */
  recent: RecentPeriods | null
}

export interface RecentPeriods {
  /** How many periods (1–6). */
  count: number
  /** 'month' or 'week' when they're all the same kind, else null. */
  period: 'week' | 'month' | null
  unit: BudgetCap['unit']
  /** Average used, in the cap's unit. */
  averageUsed: number
  /** The cap when all of them had the same one, else null. */
  cap: number | null
  /** How many went over their cap. */
  overCount: number
}

/**
 * Budget History (SPEC.md §6 "History"): how each past and current budget did.
 * Rolling budgets get a row per period, `total` budgets a row each (every restart
 * is a new one). History starts at the project's first session, so a budget that
 * covers all time doesn't list empty years before the work began.
 */
export function budgetHistory(input: BudgetUsageInput): BudgetHistory {
  const { now, zone } = input
  const sessions = projectSessions(input)
  const records = projectBudgets(input.budgets, input.project.id)
  const rows: BudgetUsage[] = []
  // From the first session (or now, with none) through the current period.
  let t = sessions.reduce((min, s) => Math.min(min, s.startedAt), now)
  while (t <= now) {
    const { record, range } = budgetPeriodAt(records, t, zone)
    if (record) {
      // A project's first record covers all time (starts at 0): shown from the first session.
      const shown =
        record.period === 'total' && record.startsAt === 0 ? { start: t, end: range.end } : range
      const row = measure(input, sessions, record, shown, shown.end > now)
      if (row) rows.push(row)
    }
    t = range.end
  }
  rows.reverse()
  return { rows, recent: recentPeriods(rows) }
}

function recentPeriods(rows: readonly BudgetUsage[]): RecentPeriods | null {
  const done = rows
    .filter((r) => !r.inProgress && r.budget.period !== 'total' && r.used !== null && r.cap)
    .slice(0, 6)
  const unit = done[0]?.cap?.unit
  if (!unit) return null
  const same = done.filter((r) => r.cap!.unit === unit)
  const caps = new Set(same.map((r) => r.cap!.amount))
  const periods = new Set(same.map((r) => r.budget.period))
  return {
    count: same.length,
    period: periods.size === 1 ? (same[0]!.budget.period as 'week' | 'month') : null,
    unit,
    averageUsed: same.reduce((n, r) => n + r.used!, 0) / same.length,
    cap: caps.size === 1 ? same[0]!.cap!.amount : null,
    overCount: same.filter((r) => r.fraction! > 1).length,
  }
}

/** The project's live sessions. */
function projectSessions(input: BudgetUsageInput): Session[] {
  return input.sessions.filter((s) => s.projectId === input.project.id && s.deletedAt === null)
}

/**
 * How one record did over `range`, or null when nothing applies (no cap, and no
 * fee on a fixed-fee project). Retainer overage is the time past the included
 * hours in the range, the same per-period count hourlyBilling makes.
 */
function measure(
  input: BudgetUsageInput,
  sessions: readonly Session[],
  budget: Budget,
  range: TimeRange,
  inProgress: boolean,
): BudgetUsage | null {
  const { project, client, now } = input
  const fixed = project.billingType === 'fixed'
  const cap: BudgetCap | null =
    budget.capMinutes !== null
      ? { unit: 'minutes', amount: budget.capMinutes }
      : budget.capCents !== null && !fixed
        ? { unit: 'cents', amount: budget.capCents }
        : null
  if (!hasBudget(budget, project.billingType)) return null
  const rate = effectiveRate(project, client)
  // An hours cap measures time spent, billable or not; money only comes from billable time.
  const billableOnly = cap?.unit === 'cents'
  let spentMs = 0
  let cents = 0
  for (const s of sessions) {
    if (billableOnly && !s.billable) continue
    const ms = clippedDuration(s, range, now)
    spentMs += ms
    // Billed sessions keep the rate they were invoiced at (time billed with no rate adds nothing).
    const sessionRate = isLocked(s) ? s.billedRateCents : rate?.cents
    if (sessionRate != null) cents += exactAmountCents(ms, sessionRate)
  }
  let used: number | null = null
  if (cap?.unit === 'minutes') used = spentMs / 60_000
  else if (cap?.unit === 'cents' && rate !== null) used = Math.round(cents)
  let overage: Overage | null = null
  if (chargesOverage(project, budget)) {
    const ms = Math.max(0, spentMs - budget.capMinutes * 60_000)
    overage = { ms, cents: rate === null ? null : Math.round(exactAmountCents(ms, rate.cents)) }
  }
  const effectiveRateCents =
    fixed && budget.feeCents !== null && spentMs > 0
      ? Math.round(((budget.feeCents + (overage?.cents ?? 0)) * MS_PER_HOUR) / spentMs)
      : null
  return {
    budget,
    billingType: project.billingType,
    range,
    inProgress,
    spentMs,
    cap,
    used,
    fraction: used === null || !cap ? null : used / cap.amount,
    overage,
    effectiveRateCents,
  }
}

/**
 * Parse an hours amount someone typed into minutes: "20", "12.5", "12,5", "1:30".
 * Empty → null. Anything else throws.
 */
export function parseHours(text: string): number | null {
  const s = text.trim()
  if (s === '') return null
  const clock = /^(\d+):([0-5]\d)$/.exec(s)
  if (clock) return Number(clock[1]) * 60 + Number(clock[2])
  if (!/^\d+([.,]\d+)?$/.test(s)) {
    throw new StintError('invalid-budget', `"${text}" isn't a number of hours.`)
  }
  return Math.round(Number(s.replace(',', '.')) * 60)
}

/** Minutes → text for an hours input: 750 → "12.5", 1200 → "20". */
export function toHoursInput(minutes: number): string {
  return String(Math.round((minutes / 60) * 100) / 100)
}
