// SPDX-License-Identifier: GPL-3.0-or-later
// The Backups card's actions (SPEC.md §6 Backups): system dialogs around
// db/backup.ts, and the file handoff that finishes a restore.
//
// A restore can't replace the database while it's open, so it goes through two
// files in the data folder: Restore… checks a copy of the chosen backup into
// CHECKED_FILE; Restore Backup renames it to PENDING_FILE and restarts Stint,
// which swaps it in at launch, before opening the database.
import { existsSync, mkdirSync, renameSync } from 'node:fs'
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
import { askOpenPath, askSavePath } from './dialogs'

/** Automatic backups (before updates and restores), inside the app data folder. */
export const BACKUPS_FOLDER = 'Backups'
/** A checked copy of the chosen backup, waiting for Restore Backup. */
const CHECKED_FILE = 'restore-checked.db'
/** A confirmed backup, swapped in at the next launch. */
const PENDING_FILE = 'restore-pending.db'

const filters = [{ name: 'Stint Backup', extensions: ['db'] }]

/**
 * Call at launch, before opening the database: swap in a backup confirmed by
 * Restore Backup, and drop one that was checked but never confirmed.
 */
export function applyPendingRestore(dataDir: string, dbPath: string): void {
  removeDatabaseFiles(join(dataDir, CHECKED_FILE))
  const pending = join(dataDir, PENDING_FILE)
  if (!existsSync(pending)) return
  try {
    finishRestore(dbPath, pending)
  } catch (error) {
    console.error('[backup] could not swap in the backup', error)
    removeDatabaseFiles(pending)
    dialog.showErrorBox(
      'Stint couldn’t restore the backup',
      `Your data is unchanged. ${String(error)}`,
    )
  }
}

export interface BackupService {
  /** Ask where to save and write a backup there. Returns its path, or null if cancelled. */
  backUp(): Promise<string | null>
  /** Ask which backup to restore and check it; null if cancelled. */
  choose(): Promise<BackupSummary | null>
  /** Back up the current data, then restart with the chosen backup. */
  restore(): void
  cancel(): void
  showFolder(): void
}

export function createBackupService(opts: {
  db: Db
  dataDir: string
  window: () => BrowserWindow | null
}): BackupService {
  const backupsDir = join(opts.dataDir, BACKUPS_FOLDER)
  const checked = join(opts.dataDir, CHECKED_FILE)

  return {
    async backUp() {
      const now = Date.now()
      const path = await askSavePath(opts.window(), {
        defaultPath: join(
          app.getPath('documents'),
          `Stint Backup ${fileStamp(now).slice(0, 10)}.db`,
        ),
        filters,
      })
      if (path === null) return null
      try {
        writeBackup(opts.db, path, now)
      } catch (error) {
        console.error('[backup] could not write', error)
        throw new StintError(
          'backup-failed',
          'Stint couldn’t save the backup there. Try another folder.',
        )
      }
      return path
    },

    async choose() {
      const path = await askOpenPath(opts.window(), {
        defaultPath: app.getPath('documents'),
        filters,
        properties: ['openFile'],
      })
      return path === null ? null : prepareRestore(path, checked, Date.now())
    },

    restore() {
      if (!existsSync(checked)) {
        throw new StintError('no-backup', 'Choose a backup to restore first.')
      }
      try {
        writeAutomaticBackup(opts.db, backupsDir, { kind: 'before-restore', now: Date.now() })
        renameSync(checked, join(opts.dataDir, PENDING_FILE))
      } catch (error) {
        console.error('[backup] could not get ready to restore', error)
        throw new StintError(
          'backup-failed',
          'Stint couldn’t back up your current data, so it didn’t restore the backup.',
        )
      }
      // Start again in the window, even if this run began hidden at login.
      app.relaunch({ args: process.argv.slice(1).filter((arg) => arg !== '--hidden') })
      app.quit()
    },

    cancel() {
      removeDatabaseFiles(checked)
    },

    showFolder() {
      mkdirSync(backupsDir, { recursive: true })
      void shell.openPath(backupsDir)
    },
  }
}
