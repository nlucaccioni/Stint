// SPDX-License-Identifier: GPL-3.0-or-later
import type { Client } from '@stint/core'
import type { Db } from './connection'
import { getById, insertRow, selectRows, updateRow } from './table'
import { clientsTable as t } from './tables'

/** All non-deleted clients, including archived ones, in the user's order. */
export function listClients(db: Db): Client[] {
  return selectRows(db, t, `WHERE deleted_at IS NULL ORDER BY sort_key, id`)
}

export const getClient = (db: Db, id: string) => getById(db, t, id)
export const insertClient = (db: Db, client: Client) => insertRow(db, t, client)
export const updateClient = (db: Db, id: string, patch: Partial<Client>) =>
  updateRow(db, t, id, patch)
