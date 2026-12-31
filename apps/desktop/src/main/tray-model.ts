// SPDX-License-Identifier: GPL-3.0-or-later
import { canTakeTime } from '@stint/core'
import type { HotkeyAction, HotkeyBindings } from '../shared/hotkeys'
import { getClient } from './db/clients'
import type { Db } from './db/connection'
import { getPreferences } from './db/preferences'
import { getProject } from './db/projects'
import { getRunningSession } from './db/sessions'
import type { TrayModel } from './tray-menu'

/** What the tray menu shows, read fresh from the database. */
export function trayModel(db: Db, bindings: HotkeyBindings): TrayModel {
  const running = getRunningSession(db)
  const runningProject = running ? getProject(db, running.projectId) : null
  const runningClient = runningProject ? getClient(db, runningProject.clientId) : null
  const favorites: TrayModel['favorites'] = []
  getPreferences(db).favorites.forEach((projectId, i) => {
    const project = projectId ? getProject(db, projectId) : null
    if (!project || project.deletedAt !== null) return
    const client = getClient(db, project.clientId)
    favorites.push({
      slot: i + 1,
      projectId: project.id,
      label: `${project.name} · ${client?.name ?? '?'}`,
      running: running?.projectId === project.id,
      enabled: client !== null && canTakeTime(project, client),
      accelerator: bindings[`favorite${i + 1}` as HotkeyAction],
    })
  })
  return {
    running:
      running && runningProject
        ? {
            projectName: runningProject.name,
            clientName: runningClient?.name ?? '?',
            startedAt: running.startedAt,
          }
        : null,
    favorites,
    stopAccelerator: bindings.stop,
    switcherAccelerator: bindings.switcher,
  }
}
