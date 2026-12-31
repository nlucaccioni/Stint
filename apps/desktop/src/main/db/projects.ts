// SPDX-License-Identifier: GPL-3.0-or-later
import type { Project } from '@stint/core'
import type { Db } from './connection'
import { getById, insertRow, selectRows, updateRow } from './table'
import { projectsTable as t } from './tables'

/** All non-deleted projects, including archived ones, in the user's order. */
export function listProjects(db: Db): Project[] {
  return selectRows(db, t, `WHERE deleted_at IS NULL ORDER BY sort_key, id`)
}

export const getProject = (db: Db, id: string) => getById(db, t, id)
export const insertProject = (db: Db, project: Project) => insertRow(db, t, project)
export const updateProject = (db: Db, id: string, patch: Partial<Project>) =>
  updateRow(db, t, id, patch)
