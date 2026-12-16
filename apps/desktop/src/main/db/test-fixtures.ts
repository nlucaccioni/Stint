// SPDX-License-Identifier: GPL-3.0-or-later
// Records shared by the database tests.
import type { Client, Project, Session } from '@stint/core'
import { insertClient } from './clients'
import { openDatabase, transaction, type Db } from './connection'
import { insertProject } from './projects'
import { applySessionChanges } from './sessions'

export const HOUR = 3_600_000
export const T0 = Date.UTC(2026, 2, 10, 9)
export const sync = { createdAt: T0, updatedAt: T0, deviceId: 'dev', deletedAt: null }

export const acme: Client = {
  ...sync,
  id: 'c1',
  name: 'Acme',
  sortKey: 'i',
  color: '#336699',
  hourlyRateCents: 10_000,
  currency: 'USD',
  archived: false,
}
export const site: Project = {
  ...sync,
  id: 'p1',
  clientId: 'c1',
  name: 'Website',
  sortKey: 'i',
  hourlyRateCents: null,
  billableByDefault: true,
  archived: false,
  budgetMinutes: null,
  budgetCents: null,
  budgetPeriod: 'total',
  budgetResetDay: 1,
}

export function session(overrides: Partial<Session>): Session {
  return {
    ...sync,
    id: 's1',
    projectId: 'p1',
    startedAt: T0,
    endedAt: T0 + HOUR,
    note: '',
    billable: true,
    billingBatchId: null,
    billedRateCents: null,
    source: 'manual',
    ...overrides,
  }
}

export function addSessions(db: Db, ...sessions: Session[]) {
  transaction(db, () =>
    applySessionChanges(
      db,
      sessions.map((s) => ({ kind: 'insert' as const, session: s })),
    ),
  )
}

/** A database with one client, one project, a finished session and a running one. */
export function seeded(path: string): Db {
  const db = openDatabase(path)
  insertClient(db, acme)
  insertProject(db, site)
  addSessions(
    db,
    session({ id: 's1' }),
    session({ id: 's2', startedAt: T0 + 2 * HOUR, endedAt: null, updatedAt: T0 + 2 * HOUR }),
  )
  return db
}
