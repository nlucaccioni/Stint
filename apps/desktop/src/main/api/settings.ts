// SPDX-License-Identifier: GPL-3.0-or-later
// Settings, the ones that sync and the ones for this device, and backups.
import { basename } from 'node:path'
import { z } from 'zod'
import { StintError, validatePreferences, type Preferences } from '@stint/core'
import { hotkeyActions } from '../../shared/hotkeys'
import { getPreferences, setPreferences } from '../db/preferences'
import type { ApiContext, ApiHandlers } from './context'
import { id } from './schemas'

const preferenceEdits = z.strictObject({
  idleMinutes: z.number().optional(),
  nudgeHours: z.number().optional(),
  weekStartsOn: z.number().optional(),
  defaultCurrency: z.string().max(3).optional(),
  favorites: z.array(id.nullable()).max(20).optional(),
  billingRoundingMinutes: z.number().optional(),
  billingRoundingMode: z.enum(['up', 'nearest']).optional(),
  billingRoundingScope: z.enum(['project', 'day', 'session']).optional(),
})

export function settingsHandlers(context: ApiContext) {
  const { db, deps, ctx, existingProject } = context
  let lastBackupPath: string | null = null

  function hotkeys() {
    if (!deps.hotkeys) throw new Error('Shortcuts are not available.')
    return deps.hotkeys
  }

  function backups() {
    if (!deps.backups) throw new Error('Backups are not available.')
    return deps.backups
  }

  function localApi() {
    if (!deps.localApi) throw new Error('The Local API is not available.')
    return deps.localApi
  }

  function savePreferences(values: Partial<Preferences>): Preferences {
    setPreferences(db, values, ctx())
    const prefs = getPreferences(db)
    deps.onPreferencesChanged?.(prefs)
    return prefs
  }

  return {
    getPreferences: () => getPreferences(db),

    updatePreferences: (...args) => {
      const [edits] = z.tuple([preferenceEdits]).parse(args)
      const valid = validatePreferences(edits as Partial<Preferences>)
      for (const projectId of valid.favorites ?? []) if (projectId) existingProject(projectId)
      return savePreferences(valid)
    },

    getHotkeys: () => hotkeys().state(),

    setHotkey: (...args) => {
      const [action, accelerator] = z
        .tuple([z.enum(hotkeyActions), z.string().min(1).max(100).nullable()])
        .parse(args)
      return hotkeys().set(action, accelerator)
    },

    resetHotkeys: () => hotkeys().reset(),

    pauseHotkeys: (...args) => {
      const [paused] = z.tuple([z.boolean()]).parse(args)
      return hotkeys().setPaused(paused)
    },

    getLaunchAtLogin: () => deps.loginItem?.get() ?? { enabled: false, available: false },

    setLaunchAtLogin: (...args) => {
      const [enabled] = z.tuple([z.boolean()]).parse(args)
      const item = deps.loginItem
      if (!item || !item.get().available) {
        throw new StintError(
          'not-available',
          'Launch at login is only available in the installed app.',
        )
      }
      item.set(enabled)
      return item.get()
    },

    getLocalApi: () => localApi().status(),

    setLocalApi: (...args) => {
      const [edits] = z
        .tuple([z.strictObject({ enabled: z.boolean().optional(), port: z.number().optional() })])
        .parse(args)
      return localApi().update(edits)
    },

    regenerateLocalApiToken: (...args) => {
      z.tuple([]).parse(args)
      return localApi().regenerateToken()
    },

    backUp: async (...args) => {
      z.tuple([]).parse(args)
      const path = await backups().backUp()
      if (path === null) return null
      lastBackupPath = path
      return basename(path)
    },

    showBackupFile: (...args) => {
      z.tuple([]).parse(args)
      if (lastBackupPath) deps.revealFile?.(lastBackupPath)
    },

    showAutomaticBackups: (...args) => {
      z.tuple([]).parse(args)
      backups().showFolder()
    },

    chooseBackupToRestore: async (...args) => {
      z.tuple([]).parse(args)
      return backups().choose()
    },

    restoreBackup: (...args) => {
      z.tuple([]).parse(args)
      backups().restore()
    },

    cancelRestore: (...args) => {
      z.tuple([]).parse(args)
      backups().cancel()
    },
  } satisfies Partial<ApiHandlers>
}
