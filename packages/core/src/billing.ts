// SPDX-License-Identifier: GPL-3.0-or-later
// Billing batches (SPEC.md §6 "Billing batches"). Billing status is always derived
// from a session's batch, never stored. Batches lock their sessions; unlocking is a
// deliberate action. Like other core actions, these return changes to save.
import { differenceInCalendarDays } from 'date-fns'
import { tz } from '@date-fns/tz'
import { insert, update, type ChangeContext, type SessionChange } from './changes'
import { StintError } from './errors'
import { newId as defaultNewId } from './ids'
import {
  ALL_HOURLY,
  isOverageBilled,
  onlyMonths,
  sessionMonthStarts,
  type HourlyBilling,
  type OverageMonth,
} from './overage'
import { ALL_TIME_RANGE } from './ranges'
import { effectiveRate, exactAmountCents } from './rates'
import { dayRange, sessionDuration } from './time'
import type {
  BillingBatch,
  BillingStatus,
  Client,
  Money,
  Project,
  RoundingMode,
  RoundingScope,
  Session,
  TimeRange,
} from './types'

export function billingStatus(
  session: Pick<Session, 'billingBatchId'>,
  batches: ReadonlyMap<string, Pick<BillingBatch, 'paidAt'>>,
): BillingStatus {
  if (session.billingBatchId === null) return 'unbilled'
  // A missing batch shouldn't happen; treat the session as billed so it stays locked.
  return batches.get(session.billingBatchId)?.paidAt != null ? 'paid' : 'billed'
}

/** Sessions in a billing batch are read-only until explicitly unlocked. */
export function isLocked(session: Pick<Session, 'billingBatchId'>): boolean {
  return session.billingBatchId !== null
}

// ---------------------------------------------------------------------------
// Rounding

export interface Rounding {
  /** Round to this many minutes; 0 = no rounding. */
  minutes: number
  mode: RoundingMode
  scope: RoundingScope
}

export const ROUNDING_STEPS = [0, 1, 5, 6, 10, 15, 30, 60] as const

export const ROUNDING_SCOPES: readonly RoundingScope[] = ['project', 'day', 'session']

/** A length of time after rounding. */
export function roundDuration(ms: number, rounding: Pick<Rounding, 'minutes' | 'mode'>): number {
  if (rounding.minutes <= 0 || ms <= 0) return ms
  const step = rounding.minutes * 60_000
  const steps = rounding.mode === 'up' ? Math.ceil(ms / step) : Math.round(ms / step)
  return steps * step
}

// ---------------------------------------------------------------------------
// What can be billed

/**
 * Sessions that can go into a new batch for `clientId` (or just its project
 * `projectId`): on an hourly project, unbilled, billable, finished, and *started*
 * within `range` (whole sessions; you can't bill half).
 */
export function batchCandidates(
  sessions: readonly Session[],
  projects: readonly Project[],
  clientId: string,
  range: TimeRange,
  projectId?: string,
): Session[] {
  // Fixed-fee projects are invoiced outside Stint, overage included (SPEC.md §6).
  const ownProjects = new Set(
    projects
      .filter(
        (p) =>
          p.clientId === clientId &&
          p.billingType === 'hourly' &&
          (projectId === undefined || p.id === projectId),
      )
      .map((p) => p.id),
  )
  return sessions
    .filter(
      (s) =>
        s.deletedAt === null &&
        s.billingBatchId === null &&
        s.billable &&
        s.endedAt !== null &&
        ownProjects.has(s.projectId) &&
        s.startedAt >= range.start &&
        s.startedAt < range.end,
    )
    .sort((a, b) => a.startedAt - b.startedAt)
}

/**
 * Finished retainer months (unbilledOverageMonths) that can go into a batch for
 * `clientId` (or just its project `projectId`): a month counts when its last day
 * is within `range`.
 */
export function overageCandidates(
  months: readonly OverageMonth[],
  projects: readonly Project[],
  clientId: string,
  range: TimeRange,
  projectId?: string,
): OverageMonth[] {
  const own = new Set(
    projects
      .filter((p) => p.clientId === clientId && (projectId === undefined || p.id === projectId))
      .map((p) => p.id),
  )
  return months.filter(
    (m) => own.has(m.projectId) && m.range.end - 1 >= range.start && m.range.end - 1 < range.end,
  )
}

/** The sessions behind overage months, each once (even when it spans two months). */
export function monthSessions(
  months: readonly OverageMonth[],
  sessions: readonly Session[],
): Session[] {
  const ids = new Set(months.flatMap((m) => m.sessionIds))
  return sessions.filter((s) => ids.has(s.id))
}

export interface BillingSummary {
  count: number
  /** Actual tracked time. */
  ms: number
  /** Time as billed (after rounding). */
  billedMs: number
  /** null when no session has a rate. */
  amount: Money | null
}

/** One line of an invoice: a project's time at one rate, or one month's retainer overage. */
export interface BillingLine {
  projectId: string
  /** For a month's retainer overage: that month's start. null for hourly time. */
  overageMonth: number | null
  /** Hourly rate in cents; null when neither the project nor the client has one. */
  rateCents: number | null
  count: number
  /** Actual tracked time. */
  ms: number
  /** Time as billed (after rounding). */
  billedMs: number
  /** Rounded to the cent; null without a rate. */
  amountCents: number | null
}

/**
 * Sessions billed (or about to be billed) together for one client, as invoice
 * lines: one per project and rate, in the order each first appears. Uses each
 * session's recorded rate if billed, otherwise the current rate.
 *
 * Rounding applies to groups of sessions, by `rounding.scope`: each project's
 * total, each project's time per day (in `zone`), or each session. Sessions at
 * different rates are never rounded together, so a group is always inside one line.
 *
 * Sessions on a retainer billed as overage (see isOverageBilled) count only their
 * overage time, as one line per month, rounded once as the month's total.
 */
export function billingLines(
  sessions: readonly Session[],
  projects: readonly Project[],
  client: Client,
  rounding: Rounding,
  now: number,
  zone: string,
  hourly: HourlyBilling = ALL_HOURLY,
): BillingLine[] {
  const projectById = new Map(projects.map((p) => [p.id, p]))
  const lines = new Map<string, BillingLine>()
  const groups = new Map<string, { line: BillingLine; ms: number }>()
  const add = (
    lineKey: string,
    groupKey: string,
    s: Session,
    rate: number | null,
    ms: number,
    month: number | null,
  ) => {
    let line = lines.get(lineKey)
    if (!line) {
      line = {
        projectId: s.projectId,
        overageMonth: month,
        rateCents: rate,
        count: 0,
        ms: 0,
        billedMs: 0,
        amountCents: null,
      }
      lines.set(lineKey, line)
    }
    line.count += 1
    line.ms += ms
    const group = groups.get(groupKey)
    if (group) group.ms += ms
    else groups.set(groupKey, { line, ms })
  }
  for (const s of sessions) {
    const project = projectById.get(s.projectId)
    // A billed session keeps the rate it was billed at, even none: adding a rate
    // later never changes an invoice already sent.
    const rate = isLocked(s)
      ? s.billedRateCents
      : project
        ? (effectiveRate(project, client)?.cents ?? null)
        : null
    if (isOverageBilled(s, hourly)) {
      for (const month of hourly.months.get(s.id) ?? []) {
        const lineKey = `${s.projectId}|${rate}|${month.start}`
        add(lineKey, lineKey, s, rate, month.ms, month.start)
      }
      continue
    }
    const lineKey = `${s.projectId}|${rate}`
    const groupKey =
      rounding.scope === 'session'
        ? s.id
        : rounding.scope === 'day'
          ? `${lineKey}|${dayRange(s.startedAt, zone).start}`
          : lineKey
    add(lineKey, groupKey, s, rate, sessionDuration(s, now), null)
  }
  for (const { line, ms } of groups.values()) line.billedMs += roundDuration(ms, rounding)
  for (const line of lines.values()) {
    if (line.rateCents !== null) {
      line.amountCents = Math.round(exactAmountCents(line.billedMs, line.rateCents))
    }
  }
  return [...lines.values()]
}

/**
 * Totals for sessions billed (or about to be billed) together for one client:
 * the sum of their invoice lines (see billingLines), so the total always matches
 * the lines.
 */
export function billingSummary(
  sessions: readonly Session[],
  projects: readonly Project[],
  client: Client,
  rounding: Rounding,
  now: number,
  zone: string,
  hourly: HourlyBilling = ALL_HOURLY,
): BillingSummary {
  const lines = billingLines(sessions, projects, client, rounding, now, zone, hourly)
  const priced = lines.filter((l) => l.amountCents !== null)
  return {
    count: sessions.length,
    ms: lines.reduce((n, l) => n + l.ms, 0),
    billedMs: lines.reduce((n, l) => n + l.billedMs, 0),
    amount: priced.length
      ? { currency: client.currency, cents: priced.reduce((n, l) => n + l.amountCents!, 0) }
      : null,
  }
}

export interface UnbilledClient extends BillingSummary {
  clientId: string
  /** When the oldest unbilled session started. */
  oldestStartedAt: number
}

/**
 * Unbilled, billable, finished time per client (for the Billing tab), largest
 * first: hourly time plus finished months' retainer overage (`months`).
 */
export function unbilledByClient(
  sessions: readonly Session[],
  projects: readonly Project[],
  clients: readonly Client[],
  rounding: Rounding,
  now: number,
  zone: string,
  hourly: HourlyBilling = ALL_HOURLY,
  months: readonly OverageMonth[] = [],
): UnbilledClient[] {
  const result: UnbilledClient[] = []
  const counted = onlyMonths(hourly, months)
  for (const client of clients) {
    const own = [
      ...batchCandidates(sessions, projects, client.id, ALL_TIME_RANGE),
      ...monthSessions(overageCandidates(months, projects, client.id, ALL_TIME_RANGE), sessions),
    ]
    if (own.length === 0) continue
    result.push({
      clientId: client.id,
      oldestStartedAt: own.reduce((min, s) => Math.min(min, s.startedAt), Infinity),
      ...billingSummary(own, projects, client, rounding, now, zone, counted),
    })
  }
  return result.sort((a, b) => b.billedMs - a.billedMs)
}

/** The zone a batch's days are counted in: its own, or `zone` for older batches. */
export function batchZone(batch: Pick<BillingBatch, 'timeZone'>, zone: string): string {
  return batch.timeZone ?? zone
}

/** Calendar days since the batch was billed, in `zone` (0 on the day itself, 1 the next day). */
export function daysWaiting(
  batch: Pick<BillingBatch, 'billedAt'>,
  now: number,
  zone: string,
): number {
  return Math.max(0, differenceInCalendarDays(now, batch.billedAt, { in: tz(zone) }))
}

// ---------------------------------------------------------------------------
// Changing batches

export interface NewBatchInput {
  clientId: string
  range: TimeRange
  sessionIds: readonly string[]
  /** Finished retainer months to bill (OverageMonth keys): all their sessions lock. */
  overageMonths?: readonly string[]
  reference: string
  billedAt: number
  note: string
  /** The user's time zone now (see BillingBatch.timeZone). */
  timeZone: string
}

/** What a batch action changes: the batch itself and its sessions. */
export interface BatchChanges {
  batch: BillingBatch
  sessions: SessionChange[]
}

export interface BatchContext {
  /** Unbilled sessions, including every session of the overage months. */
  sessions: readonly Session[]
  projects: readonly Project[]
  client: Client
  /** Finished retainer months with overage to bill (unbilledOverageMonths). */
  overageMonths?: readonly OverageMonth[]
}

/**
 * Create a batch from chosen sessions and overage months. Each session must be
 * eligible (see batchCandidates), and each month still unbilled; a month locks
 * all its sessions. Each records its current rate, and the batch records the
 * current rounding.
 */
export function createBatch(
  input: NewBatchInput,
  context: BatchContext & { rounding: Rounding },
  ctx: ChangeContext,
): BatchChanges {
  const batch: BillingBatch = {
    id: (ctx.newId ?? defaultNewId)(),
    createdAt: ctx.now,
    updatedAt: ctx.now,
    deviceId: ctx.deviceId,
    deletedAt: null,
    clientId: input.clientId,
    rangeStart: input.range.start,
    rangeEnd: input.range.end,
    reference: input.reference.trim(),
    billedAt: input.billedAt,
    paidAt: null,
    note: input.note.trim(),
    roundingMinutes: context.rounding.minutes,
    roundingMode: context.rounding.mode,
    roundingScope: context.rounding.scope,
    timeZone: input.timeZone,
  }
  return { batch, sessions: lockChoice(batch, input, context, ctx) }
}

/** Add more eligible sessions and overage months (same client) to an unpaid batch. */
export function addToBatch(
  batch: BillingBatch,
  choice: { sessionIds: readonly string[]; overageMonths?: readonly string[] },
  context: BatchContext,
  ctx: ChangeContext,
): SessionChange[] {
  assertUnpaid(batch, 'Mark the batch unpaid before adding to it.')
  return lockChoice(batch, choice, context, ctx)
}

/**
 * Lock a batch choice into the batch: each chosen session (eligible, see
 * batchCandidates) and every session of each chosen month (marked
 * billedOverage), at its current rate.
 */
function lockChoice(
  batch: BillingBatch,
  choice: { sessionIds: readonly string[]; overageMonths?: readonly string[] },
  context: BatchContext,
  ctx: ChangeContext,
): SessionChange[] {
  const keys = new Set(choice.overageMonths ?? [])
  if (choice.sessionIds.length === 0 && keys.size === 0) {
    throw new StintError('batch-empty', 'Choose at least one session to bill.')
  }
  const eligible = new Map(
    batchCandidates(context.sessions, context.projects, batch.clientId, ALL_TIME_RANGE).map((s) => [
      s.id,
      s,
    ]),
  )
  const hourly = choice.sessionIds.map((id) => {
    const s = eligible.get(id)
    if (!s) throw new StintError('not-eligible', 'One of the sessions can no longer be billed.')
    return s
  })
  const offered = new Map(
    overageCandidates(
      context.overageMonths ?? [],
      context.projects,
      batch.clientId,
      ALL_TIME_RANGE,
    ).map((m) => [m.key, m]),
  )
  // Each session of the chosen months, with the span of those months it's in.
  const spans = new Map<string, TimeRange>()
  for (const key of keys) {
    const month = offered.get(key)
    if (!month) {
      throw new StintError('not-eligible', 'One of the overage months can no longer be billed.')
    }
    assertNotBilledLater(month, batch, context.sessions)
    for (const id of month.sessionIds) {
      const span = spans.get(id)
      spans.set(id, {
        start: Math.min(span?.start ?? Infinity, month.range.start),
        end: Math.max(span?.end ?? -Infinity, month.range.end),
      })
    }
  }
  const overage = context.sessions.filter((s) => spans.has(s.id))
  // Every session of each month must be there to lock, or its overage could change.
  if (overage.length !== spans.size) {
    throw new StintError('not-eligible', 'One of the overage months can no longer be billed.')
  }

  const projectById = new Map(context.projects.map((p) => [p.id, p]))
  const lock = (s: Session, billedOverage: boolean) => {
    const project = projectById.get(s.projectId)
    const rate = project ? (effectiveRate(project, context.client)?.cents ?? null) : null
    return update(ctx, s.id, { billingBatchId: batch.id, billedRateCents: rate, billedOverage })
  }
  return [
    ...hourly.map((s) => lock(s, false)),
    ...overage.flatMap((s) => [
      // A session crossing into a month that isn't billed is split there, so
      // every billed session lies within its months and nothing else is billed.
      ...splitTo(s, spans.get(s.id)!, ctx),
      lock(s, true),
    ]),
  ]
}

/**
 * Split a finished session so the piece with its id lies within `span`: its
 * time before and after becomes new unbilled sessions. Nothing if it already does.
 */
function splitTo(s: Session, span: TimeRange, ctx: ChangeContext): SessionChange[] {
  const start = Math.max(s.startedAt, span.start)
  const end = Math.min(s.endedAt!, span.end)
  if (start === s.startedAt && end === s.endedAt) return []
  const piece = (startedAt: number, endedAt: number) =>
    insert(ctx, {
      projectId: s.projectId,
      startedAt,
      endedAt,
      note: s.note,
      billable: s.billable,
      billingBatchId: null,
      billedRateCents: null,
      billedOverage: false,
      source: 'split',
    })
  return [
    update(ctx, s.id, { startedAt: start, endedAt: end }),
    ...(s.startedAt < start ? [piece(s.startedAt, start)] : []),
    ...(end < s.endedAt! ? [piece(end, s.endedAt!)] : []),
  ]
}

const LATER_BATCH =
  'This month’s overage is also billed in a later batch. Take it out of that one first.'

/**
 * A month's overage can't go into a batch older than one already billing the
 * same month: billed sessions count batch by batch, so the later one's figure
 * would change.
 */
function assertNotBilledLater(
  month: OverageMonth,
  batch: BillingBatch,
  sessions: readonly Session[],
): void {
  const later = sessions.some(
    (s) =>
      s.billedOverage &&
      s.deletedAt === null &&
      s.projectId === month.projectId &&
      s.billingBatchId! > batch.id &&
      s.startedAt < month.range.end &&
      (s.endedAt ?? Infinity) > month.range.start,
  )
  if (later) throw new StintError('billed-later', LATER_BATCH)
}

/**
 * Overage can't be released from a batch while a later batch bills the same
 * month: that batch's figure would change. `sessions` are the projects'
 * sessions; `hourly` places them in their months.
 */
function assertNoLaterOverage(
  released: readonly Session[],
  sessions: readonly Session[],
  hourly: HourlyBilling,
): void {
  for (const s of released) {
    if (!s.billedOverage) continue
    const months = new Set(sessionMonthStarts(s, hourly))
    const later = sessions.some(
      (o) =>
        o.billedOverage &&
        o.deletedAt === null &&
        o.projectId === s.projectId &&
        o.billingBatchId! > s.billingBatchId! &&
        sessionMonthStarts(o, hourly).some((m) => months.has(m)),
    )
    if (later) throw new StintError('billed-later', LATER_BATCH)
  }
}

const UNLOCKED = { billingBatchId: null, billedRateCents: null, billedOverage: false }

/**
 * Take a session out of its batch so it can be edited again. A session billed as
 * a month's overage takes the whole month with it (every session of that month
 * on the project in this batch, and any month those reach into): otherwise an
 * edit could move overage onto sessions that stay billed. Refused while a later
 * batch bills the same month. `sessions` includes the project's sessions in
 * every batch; `hourly` places them in their months.
 */
export function unlockSession(
  session: Session,
  sessions: readonly Session[],
  hourly: HourlyBilling,
  ctx: ChangeContext,
): SessionChange[] {
  if (!isLocked(session)) throw new StintError('not-locked', 'This session isn’t billed.')
  const released = unlockedTogether(session, sessions, hourly)
  assertNoLaterOverage(released, sessions, hourly)
  return released.map((s) => update(ctx, s.id, UNLOCKED))
}

/**
 * The sessions unlocking `session` releases: itself, or its whole overage months
 * in its batch. `sessions` must include the batch's sessions.
 */
export function unlockedTogether(
  session: Session,
  sessions: readonly Session[],
  hourly: HourlyBilling,
): Session[] {
  if (!session.billedOverage) return [session]
  const peers = sessions.filter(
    (s) =>
      s.billingBatchId === session.billingBatchId &&
      s.billedOverage &&
      s.projectId === session.projectId &&
      s.id !== session.id,
  )
  const released = [session]
  const months = new Set(sessionMonthStarts(session, hourly))
  for (let grew = true; grew;) {
    grew = false
    for (let i = peers.length - 1; i >= 0; i--) {
      const theirs = sessionMonthStarts(peers[i]!, hourly)
      if (!theirs.some((m) => months.has(m))) continue
      for (const m of theirs) months.add(m)
      released.push(peers.splice(i, 1)[0]!)
      grew = true
    }
  }
  return released
}

/**
 * Un-bill a whole batch: release its sessions and delete the batch. Unpaid
 * batches only, and not while a later batch bills a month whose overage this one
 * bills (`overage`: the projects' sessions and their months).
 */
export function unbillBatch(
  batch: BillingBatch,
  sessions: readonly Session[],
  ctx: ChangeContext,
  overage: { sessions: readonly Session[]; hourly: HourlyBilling } = {
    sessions: [],
    hourly: ALL_HOURLY,
  },
): BatchChanges {
  assertUnpaid(batch, 'Mark the batch unpaid before un-billing it.')
  assertNoLaterOverage(
    sessions.filter((s) => s.billingBatchId === batch.id),
    overage.sessions,
    overage.hourly,
  )
  return {
    batch: { ...batch, deletedAt: ctx.now, updatedAt: ctx.now, deviceId: ctx.deviceId },
    sessions: sessions
      .filter((s) => s.billingBatchId === batch.id)
      .map((s) => update(ctx, s.id, UNLOCKED)),
  }
}

export interface BatchEdits {
  reference?: string
  note?: string
  billedAt?: number
  /** Set a date to mark paid; null to mark unpaid. */
  paidAt?: number | null
}

export function editBatch(
  batch: BillingBatch,
  edits: BatchEdits,
  ctx: ChangeContext,
): BillingBatch {
  return {
    ...batch,
    ...(edits.reference !== undefined ? { reference: edits.reference.trim() } : {}),
    ...(edits.note !== undefined ? { note: edits.note.trim() } : {}),
    ...(edits.billedAt !== undefined ? { billedAt: edits.billedAt } : {}),
    ...(edits.paidAt !== undefined ? { paidAt: edits.paidAt } : {}),
    updatedAt: ctx.now,
    deviceId: ctx.deviceId,
  }
}

function assertUnpaid(batch: BillingBatch, message: string): void {
  if (batch.paidAt !== null) throw new StintError('batch-paid', message)
}
