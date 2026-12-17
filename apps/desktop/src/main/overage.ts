// SPDX-License-Identifier: GPL-3.0-or-later
// Retainer overage worked out from the database (SPEC.md §6): which time is
// billed by the hour, and the finished months with overage still to bill. Shared
// by the IPC API and the Local API.
import {
  hourlyBilling,
  retainerOverage,
  unbilledOverageMonths,
  type HourlyBilling,
  type OverageMonth,
  type Project,
  type Session,
} from '@stint/core'
import type { Db } from './db/connection'
import { listBudgets } from './db/budgets'
import { listProjectSessions } from './db/sessions'

export interface OverageNow {
  /** The sessions overage is worked out from: every retainer project's, in full. */
  sessions: Session[]
  hourly: HourlyBilling
  /** Finished retainer months with unbilled overage (worked out when asked for). */
  months: () => OverageMonth[]
}

/**
 * Overage depends on the whole month's time, so this reads in full the sessions
 * of every project with a retainer that bills overage (a project switched back
 * to hourly included, for what it billed).
 */
export function overageNow(db: Db, projects: Project[], now: number, zone: string): OverageNow {
  const budgets = listBudgets(db)
  const withOverage = [...new Set(budgets.filter(retainerOverage).map((b) => b.projectId))]
  const sessions = withOverage.length > 0 ? listProjectSessions(db, withOverage) : []
  const hourly = hourlyBilling({ projects, budgets, sessions, now, zone })
  return {
    sessions,
    hourly,
    months: () => unbilledOverageMonths({ sessions, billing: hourly, now }),
  }
}
