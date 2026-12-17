// SPDX-License-Identifier: GPL-3.0-or-later
// Which time is billed by the hour (SPEC.md §6 "Fixed-fee projects"). On an
// hourly project that's its billable sessions. On a fixed-fee project it's only
// retainer overage: each month's time fills the included hours first, in the
// order it was worked, and the rest is overage. Overage is kept as the spans of
// each session past the cap, so any range (a day, a custom week) can be clipped
// to it like ordinary time.
import { budgetRange, projectBudgets, retainerOverage } from './budget'
import { isLocked } from './billing'
import { clippedDuration } from './time'
import type { Budget, Project, Session, TimeRange } from './types'

export interface HourlyBilling {
  /** Fixed-fee project ids. */
  fixed: ReadonlySet<string>
  /** Per session on a fixed-fee project: its overage spans, if it has any. */
  overage: ReadonlyMap<string, readonly TimeRange[]>
}

/** For views that don't involve fixed-fee projects (and tests). */
export const ALL_HOURLY: HourlyBilling = { fixed: new Set(), overage: new Map() }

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
  const byProject = new Map<string, Session[]>()
  for (const s of input.sessions) {
    if (s.deletedAt !== null || !fixed.has(s.projectId)) continue
    const list = byProject.get(s.projectId)
    if (list) list.push(s)
    else byProject.set(s.projectId, [s])
  }

  for (const [projectId, sessions] of byProject) {
    const records = projectBudgets(input.budgets, projectId)
    if (!records.some(retainerOverage)) continue
    // Time used so far in each period, keyed by record and period start.
    const used = new Map<string, number>()
    sessions.sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id))
    for (const s of sessions) {
      const spans = overageSpans(s, records, used, input.now, input.zone)
      if (spans.length > 0) overage.set(s.id, spans)
    }
  }
  return { fixed, overage }
}

/** Walk one session through the periods it covers, adding to `used` as it goes. */
function overageSpans(
  s: Session,
  records: readonly Budget[],
  used: Map<string, number>,
  now: number,
  zone: string,
): TimeRange[] {
  const spans: TimeRange[] = []
  const end = s.endedAt ?? now
  let t = s.startedAt
  while (t < end) {
    const index = records.findLastIndex((b) => b.startsAt <= t)
    const record = index === -1 ? null : records[index]!
    const nextStart = records[index + 1]?.startsAt ?? Infinity
    if (!record || !retainerOverage(record)) {
      // Nothing to count until the next record starts.
      t = Math.min(end, nextStart)
      continue
    }
    const period = budgetRange(record, t, zone)
    const pieceEnd = Math.min(end, period.end, nextStart)
    const key = `${record.id}:${period.start}`
    const before = used.get(key) ?? 0
    const overFrom = t + Math.max(0, record.capMinutes * 60_000 - before)
    if (overFrom < pieceEnd) spans.push({ start: overFrom, end: pieceEnd })
    used.set(key, before + (pieceEnd - t))
    t = pieceEnd
  }
  return spans
}

export function isFixedFee(s: Pick<Session, 'projectId'>, billing: HourlyBilling): boolean {
  return billing.fixed.has(s.projectId)
}

/**
 * True when the session's time is billed by its Billable flag: on an hourly
 * project, or billed before its project became fixed-fee (invoices don't change).
 */
function billedByFlag(s: Session, billing: HourlyBilling): boolean {
  return !isFixedFee(s, billing) || isLocked(s)
}

/** True if any of the session is billed by the hour. */
export function isBilledHourly(s: Session, billing: HourlyBilling): boolean {
  return billedByFlag(s, billing) ? s.billable : billing.overage.has(s.id)
}

/**
 * The part of a session inside `range` that's billed by the hour: all of it for
 * a billable session on an hourly project (or one billed before its project
 * became fixed-fee), only its overage on a fixed-fee one.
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
