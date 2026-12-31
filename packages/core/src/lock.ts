// SPDX-License-Identifier: GPL-3.0-or-later
// Whether a session is in a billing batch, and its fields when it isn't. In a file of its own, importing only
// types, because billing, budgets and overage all need it and build on each other.
import type { Session } from './types'

/** Sessions in a billing batch are read-only until explicitly unlocked. */
export function isLocked(session: Pick<Session, 'billingBatchId'>): boolean {
  return session.billingBatchId !== null
}

/** The billing fields of a session that isn't in a batch: a new one, or one taken out. */
export const UNBILLED = {
  billingBatchId: null,
  billedRateCents: null,
  billedOverage: false,
} as const satisfies Partial<Session>
