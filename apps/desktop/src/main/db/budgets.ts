// SPDX-License-Identifier: GPL-3.0-or-later
import type { Budget } from '@stint/core'
import type { Db } from './connection'
import { fromRow, insertRow, selectList, updateRow } from './table'
import { budgetsTable as t } from './tables'

/** Budget records of projects that haven't been deleted, oldest first. */
export function listBudgets(db: Db): Budget[] {
  return db
    .prepare(
      `SELECT ${selectList(t)} FROM budgets
       WHERE deleted_at IS NULL
         AND project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL)
       ORDER BY starts_at, created_at, id`,
    )
    .all()
    .map((row) => fromRow(t, row))
}

export const insertBudget = (db: Db, budget: Budget) => insertRow(db, t, budget)
export const updateBudget = (db: Db, id: string, patch: Partial<Budget>) =>
  updateRow(db, t, id, patch)

/** Soft-deletes the budget records of `projectIds` (when the projects are deleted). */
export function deleteProjectBudgets(
  db: Db,
  projectIds: readonly string[],
  stamp: { updatedAt: number; deviceId: string },
): void {
  const statement = db.prepare(
    `UPDATE budgets SET deleted_at = ?, updated_at = ?, device_id = ?
     WHERE project_id = ? AND deleted_at IS NULL`,
  )
  for (const id of projectIds) statement.run(stamp.updatedAt, stamp.updatedAt, stamp.deviceId, id)
}
