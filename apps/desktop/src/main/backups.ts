// SPDX-License-Identifier: GPL-3.0-or-later
// The Backups card's actions (SPEC.md §6 Backups): system dialogs around
// db/backup.ts, and the file swap that finishes a restore.
//
// A restore can't replace the database while it's open, so it happens in three
// steps: the chosen file is checked and copied next to the database; Stint backs
// up the current data and quits; once the database is closed (will-quit), the
// copy is renamed into place and the app starts again on it.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { app, dialog, shell, type BrowserWindow } from 'electron'
import { StintError } from '@stint/core'
import type { BackupSummary } from '../shared/api'
import {
  fileStamp,
  finishRestore,
  prepareRestore,
  removeDatabaseFiles,
  writeAutomaticBackup,
  writeBackup,
} from './db/backup'
import type { Db } from './db/connection'

/** Automatic backups (before updates and restores), inside the app data folder. */
export const BACKUPS_FOLDER = 'Backups'
/** A checked copy of the backup being restored, waiting for the swap. */
export const RESTORE_FILE = 'restore-pending.db'

const filters = [{ name: 'Stint Backup', extensions: ['db'] }]

export interface BackupService {
  backUp(): Promise<string | null>
  choose(): Promise<BackupSummary | null>
  restore(): void
  cancel(): void
  showFolder(): void
  /** Call after the database is closed on the way out: swaps in a chosen backup. */
  finishPendingRestore(): void
}

export function createBackupService(opts: {
  db: Db
  dbPath: string
  dataDir: string
  window: () => BrowserWindow | null
}): BackupService {
  const backupsDir = join(opts.dataDir, BACKUPS_FOLDER)
  const pendingPath = join(opts.dataDir, RESTORE_FILE)
  let chosen = false
  let restoring = false

  return {
    async backUp() {
      const now = Date.now()
      const options = {
        defaultPath: join(
          app.getPath('documents'),
          `Stint Backup ${fileStamp(now).slice(0, 10)}.db`,
        ),
        filters,
      }
      const win = opts.window()
      const result = win
        ? await dialog.showSaveDialog(win, options)
        : await dialog.showSaveDialog(options)
      if (result.canceled || !result.filePath) return null
      try {
        writeBackup(opts.db, result.filePath, now)
      } catch (error) {
        console.error('[backup] could not write', error)
        throw new StintError(
          'backup-failed',
          'Stint couldn’t save the backup there. Try another folder.',
        )
      }
      return result.filePath
    },

    async choose() {
      const options = {
        defaultPath: app.getPath('documents'),
        filters,
        properties: ['openFile' as const],
      }
      const win = opts.window()
      const result = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options)
      const path = result.filePaths[0]
      if (result.canceled || !path) return null
      chosen = false
      const summary = prepareRestore(path, pendingPath, Date.now())
      chosen = true
      return summary
    },

    restore() {
      if (!chosen) throw new StintError('no-backup', 'Choose a backup to restore first.')
      try {
        writeAutomaticBackup(opts.db, backupsDir, 'before-restore-', Date.now())
      } catch (error) {
        console.error('[backup] could not back up before restoring', error)
        throw new StintError(
          'backup-failed',
          'Stint couldn’t back up your current data, so it didn’t restore the backup.',
        )
      }
      restoring = true
      // Start again in the window, even if this run began hidden at login.
      app.relaunch({ args: process.argv.slice(1).filter((arg) => arg !== '--hidden') })
      app.quit()
    },

    cancel() {
      chosen = false
      removeDatabaseFiles(pendingPath)
    },

    showFolder() {
      mkdirSync(backupsDir, { recursive: true })
      void shell.openPath(backupsDir)
    },

    finishPendingRestore() {
      if (!restoring) return
      try {
        finishRestore(opts.dbPath, pendingPath)
      } catch (error) {
        console.error('[backup] could not swap in the backup', error)
        dialog.showErrorBox(
          'Stint couldn’t restore the backup',
          `Your data is unchanged. ${String(error)}`,
        )
      }
    },
  }
}
