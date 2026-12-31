// SPDX-License-Identifier: GPL-3.0-or-later
// The Time tab's filters (SPEC.md §6 "Time tab"): which client or project, and
// which billing state.
import { billingStatus } from './billing'
import { canTakeTime } from './catalog'
import { ALL_HOURLY, isBilledHourly, isFixedFee, type HourlyBilling } from './overage'
import type { BillingBatch, Client, Project, Session } from './types'

export type ScopeFilter =
  { kind: 'all' } | { kind: 'client'; id: string } | { kind: 'project'; id: string }

export const BILLING_FILTERS = [
  'all',
  'billable',
  'nonBillable',
  'fixedFee',
  'unbilled',
  'billed',
  'paid',
] as const
export type BillingFilter = (typeof BILLING_FILTERS)[number]

export interface SessionFilter {
  scope: ScopeFilter
  billing: BillingFilter
}

export const NO_FILTER: SessionFilter = { scope: { kind: 'all' }, billing: 'all' }

/** A filter read back from storage, or null if it isn't one. */
export function parseSessionFilter(value: unknown): SessionFilter | null {
  if (typeof value !== 'object' || value === null) return null
  const { scope, billing } = value as { scope?: unknown; billing?: unknown }
  if (!(BILLING_FILTERS as readonly unknown[]).includes(billing)) return null
  if (typeof scope !== 'object' || scope === null) return null
  const { kind, id } = scope as { kind?: unknown; id?: unknown }
  const valid = billing as BillingFilter
  if (kind === 'all') return { scope: { kind }, billing: valid }
  if ((kind === 'client' || kind === 'project') && typeof id === 'string' && id !== '') {
    return { scope: { kind, id }, billing: valid }
  }
  return null
}

/** The filter, showing all clients instead if its client or project no longer exists. */
export function resolveFilter(
  filter: SessionFilter,
  clients: readonly Pick<Client, 'id'>[],
  projects: readonly Pick<Project, 'id'>[],
): SessionFilter {
  const { scope } = filter
  if (scope.kind === 'all') return filter
  const exists = (scope.kind === 'client' ? clients : projects).some((x) => x.id === scope.id)
  return exists ? filter : { ...filter, scope: NO_FILTER.scope }
}

/**
 * The first project in scope that time can be tracked on, for a new entry to start
 * with. Undefined if the scope has none, e.g. it's an archived client.
 */
export function firstStartableProject(
  scope: ScopeFilter,
  clients: readonly Client[],
  projects: readonly Project[],
): Project | undefined {
  return projects.find((p) => {
    const client = clients.find((c) => c.id === p.clientId)
    const inScope =
      scope.kind === 'all' || (scope.kind === 'client' ? p.clientId : p.id) === scope.id
    return inScope && client !== undefined && canTakeTime(p, client)
  })
}

/**
 * Billable means billed by the hour: billable time on hourly projects and
 * retainer overage (a session counts if any of it is). Unbilled is about billing
 * batches, which fixed-fee projects don't go into.
 */
export function filterSessions(
  sessions: readonly Session[],
  filter: SessionFilter,
  projects: readonly Pick<Project, 'id' | 'clientId'>[],
  batches: ReadonlyMap<string, Pick<BillingBatch, 'paidAt'>>,
  hourly: HourlyBilling = ALL_HOURLY,
): Session[] {
  const { scope, billing } = filter
  const clientOf = new Map(projects.map((p) => [p.id, p.clientId]))
  return sessions.filter((s) => {
    if (scope.kind === 'project' && s.projectId !== scope.id) return false
    if (scope.kind === 'client' && clientOf.get(s.projectId) !== scope.id) return false
    switch (billing) {
      case 'all':
        return true
      case 'billable':
        return isBilledHourly(s, hourly)
      case 'nonBillable':
        return !isFixedFee(s, hourly) && !s.billable
      case 'fixedFee':
        return isFixedFee(s, hourly)
      case 'unbilled':
        // On a retainer, only its overage is ever billed (SPEC.md §6 "Overage in Billing").
        return (
          billingStatus(s, batches) === 'unbilled' &&
          (!isFixedFee(s, hourly) || hourly.overage.has(s.id))
        )
      default:
        return billingStatus(s, batches) === billing
    }
  })
}
