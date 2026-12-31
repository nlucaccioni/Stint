// SPDX-License-Identifier: GPL-3.0-or-later
// Actions in core don't touch the database. They return a list of changes,
// which the desktop app applies in a single transaction. This keeps the rules
// testable and lets web/sync reuse them later.
import { newId as defaultNewId } from './ids'
import type { Session, SyncFields } from './types'

export type SessionPatch = Partial<Omit<Session, 'id' | 'createdAt'>>

export type SessionChange =
  { kind: 'insert'; session: Session } | { kind: 'update'; id: string; patch: SessionPatch }

/** Inputs every action needs from the outside world. */
export interface ChangeContext {
  now: number
  deviceId: string
  /** Defaults to UUIDv7; tests pass a deterministic generator. */
  newId?: () => string
}

/** Sync fields for a changed record: when, and on which device. */
export function stamp(ctx: ChangeContext): Pick<SyncFields, 'updatedAt' | 'deviceId'> {
  return { updatedAt: ctx.now, deviceId: ctx.deviceId }
}

/** Sync fields for a new record. */
export function newSyncFields(ctx: ChangeContext): SyncFields {
  return {
    id: (ctx.newId ?? defaultNewId)(),
    createdAt: ctx.now,
    ...stamp(ctx),
    deletedAt: null,
  }
}

export function update(ctx: ChangeContext, id: string, patch: SessionPatch): SessionChange {
  return { kind: 'update', id, patch: { ...patch, ...stamp(ctx) } }
}

export function insert(ctx: ChangeContext, fields: Omit<Session, keyof SyncFields>): SessionChange {
  return { kind: 'insert', session: { ...fields, ...newSyncFields(ctx) } }
}
