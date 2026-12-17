// SPDX-License-Identifier: GPL-3.0-or-later
// Data model (SPEC.md §5). Timestamps are integer UTC epoch milliseconds;
// money is integer cents; currency is an ISO 4217 code.

/** Fields every synced record carries. */
export interface SyncFields {
  id: string
  createdAt: number
  updatedAt: number
  /** Device that last modified the record. */
  deviceId: string
  /** Soft delete: set instead of removing the row. */
  deletedAt: number | null
}

export interface Client extends SyncFields {
  name: string
  /** Position in the user's order (see order.ts). */
  sortKey: string
  color: string
  hourlyRateCents: number | null
  currency: string
  archived: boolean
}

/** Projects have no color of their own; they use their client's. */
export interface Project extends SyncFields {
  clientId: string
  name: string
  /** Position among its client's projects (see order.ts). */
  sortKey: string
  /** Overrides the client's rate when set. */
  hourlyRateCents: number | null
  /** Default for `billable` on new sessions in this project. */
  billableByDefault: boolean
  archived: boolean
  /** Paid by the hour, or a set fee (its terms are on the project's Budget records). */
  billingType: BillingType
}

export type BillingType = 'hourly' | 'fixed'

/** `total` = one cap for the whole stretch; `week`/`month` = a rolling cap. */
export type BudgetPeriod = 'total' | 'week' | 'month'

/** Retainer time past the included hours: not charged, or charged by the hour. */
export type OverageMode = 'none' | 'hourly'

/** A project's budget and fee terms as entered (SPEC.md §5 Budget). */
export interface BudgetTerms {
  /** Hours cap, in minutes. At most one of capMinutes/capCents is set. */
  capMinutes: number | null
  /** Money cap, in the client's currency (hourly projects only). */
  capCents: number | null
  period: BudgetPeriod
  /** Monthly: day of the month, 1–28. Weekly: ISO weekday, 1 = Monday … 7 = Sunday. */
  resetDay: number
  /** Fixed-fee projects only: a one-off fee (`total`) or a monthly retainer (`month`). */
  feeCents: number | null
  /** Fixed-fee monthly budgets with an hours cap only. */
  overage: OverageMode
}

/**
 * A project's budget terms from `startsAt` until its next record's, so past
 * periods keep the terms they had. The current one is the latest that has started.
 */
export interface Budget extends SyncFields, BudgetTerms {
  projectId: string
  startsAt: number
}

export type SessionSource = 'timer' | 'manual' | 'split'

export interface Session extends SyncFields {
  projectId: string
  startedAt: number
  /** null = this is the running timer. */
  endedAt: number | null
  note: string
  billable: boolean
  billingBatchId: string | null
  /**
   * The hourly rate when the session was billed (null while unbilled). Recorded so
   * a later rate change never alters an invoice that was already sent.
   */
  billedRateCents: number | null
  /**
   * True when the session was billed as part of a retainer month's overage
   * (SPEC.md §6 "Overage in Billing"): the batch counts only its overage time.
   * False while unbilled, and for time billed by the hour.
   */
  billedOverage: boolean
  source: SessionSource
}

export interface BillingBatch extends SyncFields {
  clientId: string
  rangeStart: number
  rangeEnd: number
  /** Where it was invoiced: "INV-042", "Bonsai", "PDF"… */
  reference: string
  billedAt: number
  paidAt: number | null
  note: string
  /** Billing rounding in effect when the batch was created (0 = none). */
  roundingMinutes: number
  roundingMode: RoundingMode
  /** What was rounded. Batches made before this setting existed rounded each session. */
  roundingScope: RoundingScope
  /**
   * The IANA time zone the batch was billed in, for rounding each project's time
   * per day, so travelling later doesn't regroup its days. null for batches made
   * before this was recorded: they use the current zone.
   */
  timeZone: string | null
}

export type RoundingMode = 'up' | 'nearest'

/**
 * What billing rounding applies to: each project's total in a batch, each
 * project's time per day, or each session.
 */
export type RoundingScope = 'project' | 'day' | 'session'

export type BillingStatus = 'unbilled' | 'billed' | 'paid'

export interface Money {
  currency: string
  cents: number
}

/** Half-open time range: includes `start`, excludes `end`. */
export interface TimeRange {
  start: number
  end: number
}
