// SPDX-License-Identifier: GPL-3.0-or-later
// Billing batches.
import { z } from 'zod'
import {
  ROUNDING_STEPS,
  addToBatch,
  ALL_HOURLY,
  createBatch,
  editBatch,
  unbillBatch,
  unlockSession,
  type BillingBatch,
  type Project,
} from '@stint/core'
import { overageNow } from '../overage'
import { insertBatch, listBatches, saveBatch } from '../db/batches'
import { getPreferences } from '../db/preferences'
import { listProjects } from '../db/projects'
import { listBatchSessions, listBilledSessions, listUnbilledSessions } from '../db/sessions'
import type { ApiContext, ApiHandlers } from './context'
import { id, time, note } from './schemas'

const reference = z.string().max(500)
/** Overage months to bill, as `projectId:monthStart` keys (OverageMonth.key). */
const monthKeys = z.array(z.string().max(100)).max(1_000)
const newBatch = z.strictObject({
  clientId: id,
  rangeStart: time,
  rangeEnd: time,
  sessionIds: z.array(id).max(10_000),
  overageMonths: monthKeys.optional(),
  reference,
  billedAt: time,
  note,
  // Changed for this batch in Create Batch; otherwise the default from Settings.
  rounding: z
    .strictObject({
      minutes: z
        .number()
        .refine((m) => (ROUNDING_STEPS as readonly number[]).includes(m), 'Unknown rounding'),
      mode: z.enum(['up', 'nearest']),
      scope: z.enum(['project', 'day', 'session']),
    })
    .optional(),
})
const batchEdits = z.strictObject({
  reference: reference.optional(),
  note: note.optional(),
  billedAt: time.optional(),
  paidAt: time.nullable().optional(),
})

export function billingHandlers(context: ApiContext) {
  const {
    db,
    deps,
    ctx,
    localZone,
    existingClient,
    existingSession,
    existingBatch,
    changeSessions,
  } = context
  function rounding() {
    const prefs = getPreferences(db)
    return {
      minutes: prefs.billingRoundingMinutes,
      mode: prefs.billingRoundingMode,
      scope: prefs.billingRoundingScope,
    }
  }

  /**
   * What a batch can take: unbilled sessions, plus the retainer sessions behind
   * finished months' overage (their Billable flag is ignored, so they aren't all
   * among the unbilled ones), and those months.
   */
  function batchChoices(projects: Project[]) {
    const overage = overageNow(db, projects, ctx().now, localZone())
    const sessions = new Map(listUnbilledSessions(db).map((s) => [s.id, s]))
    for (const s of overage.sessions) sessions.set(s.id, s)
    return { sessions: [...sessions.values()], overageMonths: overage.months() }
  }

  return {
    listBatches: () => listBatches(db),

    listBatchSessions: (...args) => {
      const [batchId] = z.tuple([id]).parse(args)
      return listBatchSessions(db, batchId)
    },

    listUnbilledSessions: () => listUnbilledSessions(db),

    listBilledSessions: () => listBilledSessions(db),

    createBatch: (...args) => {
      const [input] = z.tuple([newBatch]).parse(args)
      const client = existingClient(input.clientId)
      const projects = listProjects(db)
      let created: BillingBatch | null = null
      // Saving the batch and locking its sessions happen in one transaction.
      changeSessions(() => {
        const result = createBatch(
          {
            clientId: input.clientId,
            range: { start: input.rangeStart, end: input.rangeEnd },
            sessionIds: input.sessionIds,
            overageMonths: input.overageMonths,
            reference: input.reference,
            billedAt: input.billedAt,
            note: input.note,
            timeZone: localZone(),
          },
          {
            ...batchChoices(projects),
            projects,
            client,
            rounding: input.rounding ?? rounding(),
          },
          ctx(),
        )
        insertBatch(db, result.batch)
        created = result.batch
        return result.sessions
      })
      deps.onBatchesChanged?.()
      return created!
    },

    updateBatch: (...args) => {
      const [batchId, edits] = z.tuple([id, batchEdits]).parse(args)
      const batch = editBatch(existingBatch(batchId), edits, ctx())
      saveBatch(db, batch)
      deps.onBatchesChanged?.()
      return batch
    },

    addToBatch: (...args) => {
      const [batchId, sessionIds, overageMonths] = z
        .tuple([id, z.array(id).max(10_000), monthKeys.optional()])
        .parse(args)
      const batch = existingBatch(batchId)
      const client = existingClient(batch.clientId)
      const projects = listProjects(db)
      changeSessions(() =>
        addToBatch(
          batch,
          { sessionIds, overageMonths },
          {
            ...batchChoices(projects),
            projects,
            client,
          },
          ctx(),
        ),
      )
      deps.onBatchesChanged?.()
      return existingBatch(batchId)
    },

    unlockSession: (...args) => {
      const [sessionId] = z.tuple([id]).parse(args)
      const session = existingSession(sessionId)
      changeSessions(() => {
        if (!session.billedOverage) return unlockSession(session, [session], ALL_HOURLY, ctx())
        // A month's overage unlocks as a whole (and not while a later batch bills
        // it too), so the project's sessions are placed in their months.
        const overage = overageNow(db, listProjects(db), ctx().now, localZone())
        return unlockSession(session, overage.sessions, overage.hourly, ctx())
      })
      deps.onBatchesChanged?.()
      return existingSession(sessionId)
    },

    unbillBatch: (...args) => {
      const [batchId] = z.tuple([id]).parse(args)
      const batch = existingBatch(batchId)
      changeSessions(() => {
        const sessions = listBatchSessions(db, batchId)
        // Billed overage can't leave while a later batch bills the same month.
        const overage = sessions.some((s) => s.billedOverage)
          ? overageNow(db, listProjects(db), ctx().now, localZone())
          : undefined
        const result = unbillBatch(batch, sessions, ctx(), overage)
        saveBatch(db, result.batch)
        return result.sessions
      })
      deps.onBatchesChanged?.()
    },
  } satisfies Partial<ApiHandlers>
}
