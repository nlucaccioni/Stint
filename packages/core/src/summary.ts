// SPDX-License-Identifier: GPL-3.0-or-later
// Per-project numbers for the Projects tab (SPEC.md §7): unbilled billable time,
// recorded time (for delete confirmations), and budget usage. Always derived
// from sessions; a running session counts up to `now`.
import { isLocked } from './billing'
import { budgetUsage, type BudgetUsage } from './budget'
import { sessionDuration } from './time'
import type { Budget, Client, Project, Session } from './types'

export interface ProjectSummary {
  /**
   * Billable time not yet in a billing batch (resets when the client is billed).
   * 0 on a fixed-fee project: its time is never billed in Stint.
   */
  unbilledMs: number
  /** Non-billable time, all of it (it's never billed). 0 on a fixed-fee project. */
  nonBillableMs: number
  /** Fixed-fee projects: time in the current budget period. null on hourly projects. */
  periodMs: number | null
  /** All recorded time, billed or not. */
  recordedMs: number
  sessionCount: number
  /** Any session in a billing batch (the project can't be deleted). */
  hasBilledTime: boolean
  budget: BudgetUsage | null
}

export interface SummaryInput {
  /** Every non-deleted session (deleted ones are skipped anyway). */
  sessions: readonly Session[]
  projects: readonly Project[]
  clients: readonly Client[]
  budgets: readonly Budget[]
  now: number
  zone: string
}

/** Summaries keyed by project id; every project in `projects` gets one. */
export function projectSummaries(input: SummaryInput): Map<string, ProjectSummary> {
  const byProject = new Map<string, Session[]>()
  for (const s of input.sessions) {
    if (s.deletedAt !== null) continue
    const list = byProject.get(s.projectId)
    if (list) list.push(s)
    else byProject.set(s.projectId, [s])
  }
  const clients = new Map(input.clients.map((c) => [c.id, c]))
  // Each project only needs its own records (this runs every second while a timer runs).
  const budgetsByProject = new Map<string, Budget[]>()
  for (const b of input.budgets) {
    const list = budgetsByProject.get(b.projectId)
    if (list) list.push(b)
    else budgetsByProject.set(b.projectId, [b])
  }

  const out = new Map<string, ProjectSummary>()
  for (const project of input.projects) {
    const sessions = byProject.get(project.id) ?? []
    let unbilledMs = 0
    let nonBillableMs = 0
    let recordedMs = 0
    let hasBilledTime = false
    for (const s of sessions) {
      const ms = sessionDuration(s, input.now)
      recordedMs += ms
      if (!s.billable) nonBillableMs += ms
      if (isLocked(s)) hasBilledTime = true
      else if (s.billable) unbilledMs += ms
    }
    const client = clients.get(project.clientId)
    const budget = client
      ? budgetUsage({
          project,
          client,
          budgets: budgetsByProject.get(project.id) ?? [],
          sessions,
          now: input.now,
          zone: input.zone,
        })
      : null
    const fixed = project.billingType === 'fixed'
    out.set(project.id, {
      unbilledMs: fixed ? 0 : unbilledMs,
      nonBillableMs: fixed ? 0 : nonBillableMs,
      periodMs: fixed ? (budget?.spentMs ?? recordedMs) : null,
      recordedMs,
      sessionCount: sessions.length,
      hasBilledTime,
      budget,
    })
  }
  return out
}
