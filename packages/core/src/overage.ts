// SPDX-License-Identifier: GPL-3.0-or-later
// Which time is billed by the hour (SPEC.md §6 "Fixed-fee projects"). On an
// hourly project that's its billable sessions. On a fixed-fee project it's only
// retainer overage: each month's time fills the included hours first, in the
// order it was worked, and the rest is overage. Overage is kept as the spans of
// each session past the cap, so any range (a day, a custom week) can be clipped
// to it like ordinary time.
//
// A finished month's overage is billed through Stint (SPEC.md §6 "Overage in
// Billing"): billing it locks all the month's sessions, marked billedOverage.
// Billed sessions fill the included hours first, so time added to a billed month
// later becomes new overage and never changes what was billed.
import { budgetPeriodAt, projectBudgets, retainerOverage } from './budget'
import { isLocked } from './billing'
import { clippedDuration } from './time'
import type { Budget, Project, Session, TimeRange } from './types'

/** A session's share of one retainer month. */
export interface SessionMonth {
  /** The month's start (clipped to its budget record's start): identifies the month. */
  start: number
  /** The month's end (clipped to the next record's start). */
  end: number
  /** The session's overage time in that month (0 when it's within the included hours). */
  ms: number
}

export interface HourlyBilling {
  /** Fixed-fee project ids. */
  fixed: ReadonlySet<string>
  /** Per session: its overage spans, if it has any. */
  overage: ReadonlyMap<string, readonly TimeRange[]>
  /** Per session on a retainer: the months it overlaps, with its overage in each. */
  months: ReadonlyMap<string, readonly SessionMonth[]>
}

/** For views that don't involve fixed-fee projects (and tests). */
export const ALL_HOURLY: HourlyBilling = { fixed: new Set(), overage: new Map(), months: new Map() }

export interface HourlyBillingInput {
  projects: readonly Pick<Project, 'id' | 'billingType'>[]
  budgets: readonly Budget[]
  /**
   * The fixed-fee projects' sessions, back to the start of the earliest period
   * that matters: overage depends on time worked earlier in the month.
   */
  sessions: readonly Session[]
  now: number
  zone: string
}

/** Ids of the fixed-fee projects among `projects`. */
export function fixedFeeProjectIds(
  projects: readonly Pick<Project, 'id' | 'billingType'>[],
): Set<string> {
  return new Set(projects.filter((p) => p.billingType === 'fixed').map((p) => p.id))
}

export function hourlyBilling(input: HourlyBillingInput): HourlyBilling {
  const fixed = fixedFeeProjectIds(input.projects)
  const overage = new Map<string, TimeRange[]>()
  const months = new Map<string, SessionMonth[]>()
  // Fixed-fee projects, plus any with billed overage (a project switched back to
  // hourly still shows what was billed).
  const counted = new Set(fixed)
  for (const s of input.sessions) {
    if (s.billedOverage && s.deletedAt === null) counted.add(s.projectId)
  }
  const byProject = new Map<string, Session[]>()
  for (const s of input.sessions) {
    if (s.deletedAt !== null || !counted.has(s.projectId)) continue
    const list = byProject.get(s.projectId)
    if (list) list.push(s)
    else byProject.set(s.projectId, [s])
  }

  for (const [projectId, sessions] of byProject) {
    const records = projectBudgets(input.budgets, projectId)
    if (!records.some(retainerOverage)) continue
    // Time used so far in each period, keyed by record and period start.
    const used = new Map<string, number>()
    // Billed sessions first, batch by batch in the order the batches were made
    // (ids are time-ordered), so a later batch never changes an earlier one's
    // figure. Then the rest, in the order worked.
    sessions.sort(
      (a, b) =>
        Number(b.billedOverage) - Number(a.billedOverage) ||
        (a.billedOverage && b.billedOverage
          ? a.billingBatchId!.localeCompare(b.billingBatchId!)
          : 0) ||
        a.startedAt - b.startedAt ||
        a.id.localeCompare(b.id),
    )
    for (const s of sessions) {
      const walk = walkSession(s, records, used, input.now, input.zone)
      if (walk.spans.length > 0) overage.set(s.id, walk.spans)
      if (walk.months.length > 0) months.set(s.id, walk.months)
    }
  }
  return { fixed, overage, months }
}

/** Walk one session through the periods it covers, adding to `used` as it goes. */
function walkSession(
  s: Session,
  records: readonly Budget[],
  used: Map<string, number>,
  now: number,
  zone: string,
): { spans: TimeRange[]; months: SessionMonth[] } {
  const spans: TimeRange[] = []
  const months: SessionMonth[] = []
  const end = s.endedAt ?? now
  let t = s.startedAt
  while (t < end) {
    const { record, range } = budgetPeriodAt(records, t, zone)
    const pieceEnd = Math.min(end, range.end)
    if (record && retainerOverage(record)) {
      const key = `${record.id}:${range.start}`
      const before = used.get(key) ?? 0
      const overFrom = t + Math.max(0, record.capMinutes * 60_000 - before)
      if (overFrom < pieceEnd) spans.push({ start: overFrom, end: pieceEnd })
      months.push({ start: range.start, end: range.end, ms: Math.max(0, pieceEnd - overFrom) })
      used.set(key, before + (pieceEnd - t))
    }
    t = pieceEnd
  }
  return { spans, months }
}

/**
 * `billing` with only these months counted for their sessions: a session that
 * crosses into a month not being billed counts only its piece in these (billing
 * splits it there, see lockChoice).
 */
export function onlyMonths(billing: HourlyBilling, months: readonly OverageMonth[]): HourlyBilling {
  const allowed = new Map<string, Set<number>>()
  for (const m of months) {
    for (const id of m.sessionIds) {
      const starts = allowed.get(id) ?? new Set<number>()
      starts.add(m.range.start)
      allowed.set(id, starts)
    }
  }
  const filtered = new Map(billing.months)
  for (const [id, starts] of allowed) {
    filtered.set(
      id,
      (billing.months.get(id) ?? []).filter((m) => starts.has(m.start)),
    )
  }
  return { ...billing, months: filtered }
}

/** The starts of the retainer months a session overlaps (see HourlyBilling.months). */
export function sessionMonthStarts(s: Pick<Session, 'id'>, billing: HourlyBilling): number[] {
  return (billing.months.get(s.id) ?? []).map((m) => m.start)
}

export function isFixedFee(s: Pick<Session, 'projectId'>, billing: HourlyBilling): boolean {
  return billing.fixed.has(s.projectId)
}

/**
 * True when the session's time is billed by its Billable flag: on an hourly
 * project, or billed by the hour before its project became fixed-fee (invoices
 * don't change). Never for time billed as overage.
 */
function billedByFlag(s: Session, billing: HourlyBilling): boolean {
  return !s.billedOverage && (!isFixedFee(s, billing) || isLocked(s))
}

/** True when the session is (or would be) billed as part of a month's overage. */
export function isOverageBilled(s: Session, billing: HourlyBilling): boolean {
  return !billedByFlag(s, billing)
}

/** True if any of the session is billed by the hour. */
export function isBilledHourly(s: Session, billing: HourlyBilling): boolean {
  return billedByFlag(s, billing) ? s.billable : billing.overage.has(s.id)
}

/**
 * The part of a session inside `range` that's billed by the hour: all of it for
 * a billable session on an hourly project (or one billed by the hour before its
 * project became fixed-fee), only its overage otherwise.
 */
export function hourlyDuration(
  s: Session,
  billing: HourlyBilling,
  range: TimeRange,
  now: number,
): number {
  if (billedByFlag(s, billing)) {
    return s.billable ? clippedDuration(s, range, now) : 0
  }
  let ms = 0
  for (const span of billing.overage.get(s.id) ?? []) {
    ms += clippedDuration({ startedAt: span.start, endedAt: span.end }, range, now)
  }
  return ms
}

/** A finished retainer month with overage still to bill (SPEC.md §6 "Overage in Billing"). */
export interface OverageMonth {
  /** `projectId:start`, for choosing it in a batch. */
  key: string
  projectId: string
  /** The month (clipped to its budget record's start). */
  range: TimeRange
  /** Unbilled overage time. */
  ms: number
  /** The month's unbilled sessions: billing the month locks them all. */
  sessionIds: string[]
  /** Their tracked time in the month, overage or not. */
  trackedMs: number
}

/**
 * Finished retainer months on fixed-fee projects with unbilled overage, oldest
 * first. A month is finished once it has ended and no timer is running in it;
 * the current month, still growing, is never offered.
 */
export function unbilledOverageMonths(input: {
  /** The same sessions `billing` was worked out from. */
  sessions: readonly Session[]
  billing: HourlyBilling
  now: number
}): OverageMonth[] {
  const { billing, now } = input
  const months = new Map<string, OverageMonth>()
  const running = new Map<string, number>() // project → its running session's start
  for (const s of input.sessions) {
    if (s.deletedAt === null && s.endedAt === null) running.set(s.projectId, s.startedAt)
  }
  for (const s of input.sessions) {
    if (s.deletedAt !== null || isLocked(s) || !isFixedFee(s, billing)) continue
    for (const part of billing.months.get(s.id) ?? []) {
      const key = `${s.projectId}:${part.start}`
      let month = months.get(key)
      if (!month) {
        const range = { start: part.start, end: part.end }
        month = { key, projectId: s.projectId, range, ms: 0, sessionIds: [], trackedMs: 0 }
        months.set(key, month)
      }
      month.ms += part.ms
      month.sessionIds.push(s.id)
      month.trackedMs += clippedDuration(s, month.range, now)
    }
  }
  return [...months.values()]
    .filter((m) => {
      const runningSince = running.get(m.projectId)
      const timerInIt = runningSince !== undefined && runningSince < m.range.end
      return m.range.end <= now && !timerInIt && m.ms > 0
    })
    .sort((a, b) => a.range.start - b.range.start || a.projectId.localeCompare(b.projectId))
}

/**
 * The end of the latest month whose overage is billed, given the project's
 * records and sessions (0 if none). Budget edits never start a record before it,
 * so billed overage can't change.
 */
export function billedOverageEnd(
  records: readonly Budget[],
  sessions: readonly Session[],
  zone: string,
): number {
  // A billed session lies within its month (see lockChoice), so its start places it.
  let lastStart = -1
  for (const s of sessions) {
    if (s.billedOverage && s.deletedAt === null) lastStart = Math.max(lastStart, s.startedAt)
  }
  return lastStart < 0 ? 0 : budgetPeriodAt(records, lastStart, zone).range.end
}

/**
 * How much of a retainer month's overage is billed and how much isn't (Budget
 * History). Billed sessions fill the included hours first, so the billed part is
 * their time past the cap.
 */
export function overageSplit(input: {
  /** The project's sessions. */
  sessions: readonly Session[]
  range: TimeRange
  capMinutes: number
  /** The month's overage (its time past the cap). */
  overageMs: number
  now: number
}): { billedMs: number; unbilledMs: number } {
  let billedTime = 0
  for (const s of input.sessions) {
    if (s.deletedAt === null && s.billedOverage) {
      billedTime += clippedDuration(s, input.range, input.now)
    }
  }
  const billedMs = Math.min(input.overageMs, Math.max(0, billedTime - input.capMinutes * 60_000))
  return { billedMs, unbilledMs: input.overageMs - billedMs }
}
