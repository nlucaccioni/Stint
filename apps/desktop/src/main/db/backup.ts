// SPDX-License-Identifier: GPL-3.0-or-later
// Backing up and restoring the database file (SPEC.md §6 Backups). Plain file and
// SQLite work, no Electron, so it can be tested against real temporary files.
//
// A backup is a single SQLite file made with VACUUM INTO: a complete, consistent
// copy taken while Stint runs, including changes still in the write-ahead log
// (stint.db-wal), which a plain file copy would miss.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { StintError } from '@stint/core'
import type { BackupSummary } from '../../shared/api'
import type { Db } from './connection'
import { migrations } from './migrations'

/** How many automatic backups of each kind to keep in the Backups folder. */
export const KEEP_AUTOMATIC = 5

/**
 * Write a backup of `db` to `path`, replacing any file there. It goes to a
 * temporary file first and is renamed into place, so a failure never leaves a
 * half-written backup or replaces a good one. A running timer is saved as
 * ending at `runningEndsAt` (by default, now).
 */
export function writeBackup(db: Db, path: string, now: number, runningEndsAt = now): void {
  const temp = `${path}.${process.pid}.tmp`
  removeDatabaseFiles(temp)
  try {
    // VACUUM INTO takes an expression, so the path can be a bound parameter.
    db.prepare('VACUUM INTO ?').run(temp)
    withDatabase(temp, (copy) => {
      endRunningSessions(copy, runningEndsAt, now)
      settle(copy)
    })
    renameSync(temp, path)
  } catch (error) {
    removeDatabaseFiles(temp)
    throw error
  }
}

export interface AutomaticBackup {
  kind: 'before-update' | 'before-restore'
  now: number
  /** Goes in the file name after the kind, e.g. the schema version. */
  detail?: string
  /** When a timer still running should end in the backup (default: now). */
  runningEndsAt?: number
}

/**
 * Back up `db` into `dir` as `{kind}-{detail}{date-time}.db`, then delete all
 * but the newest few of that kind (whatever their detail).
 */
export function writeAutomaticBackup(db: Db, dir: string, backup: AutomaticBackup): void {
  const { kind, now, detail = '' } = backup
  mkdirSync(dir, { recursive: true })
  writeBackup(db, join(dir, `${kind}-${detail}${fileStamp(now)}.db`), now, backup.runningEndsAt)
  pruneBackups(dir, `${kind}-`, KEEP_AUTOMATIC)
}

/**
 * Get a backup file ready to restore: copy it (and its -wal file, if it has one)
 * to `temp`, check the copy is a Stint database this version can open, and end
 * any timer still running in it. The original file is never opened.
 * Throws a StintError with a message for the user if it can't be used.
 */
export function prepareRestore(source: string, temp: string, now: number): BackupSummary {
  removeDatabaseFiles(temp)
  try {
    copyFileSync(source, temp)
    // A copy of the data folder keeps recent changes in stint.db-wal; SQLite
    // applies them when it opens the copy, as long as the two sit side by side.
    let modifiedAt = statSync(source).mtimeMs
    const wal = statSync(`${source}-wal`, { throwIfNoEntry: false })
    if (wal) {
      copyFileSync(`${source}-wal`, `${temp}-wal`)
      modifiedAt = Math.max(modifiedAt, wal.mtimeMs)
    }
    return withDatabase(temp, (copy) => {
      const summary = checkBackup(copy)
      // Backups from Back Up… have no running timer; a hand-made copy might.
      endRunningSessions(copy, Math.min(Math.floor(modifiedAt), now), now)
      settle(copy)
      return summary
    })
  } catch (error) {
    removeDatabaseFiles(temp)
    if (error instanceof StintError) throw error
    throw new StintError('not-a-backup', 'This file isn’t a Stint backup, or it’s damaged.')
  }
}

/**
 * Put a prepared backup in place of the database, before it's opened. The old
 * database and its -wal and -shm files are moved aside first (a -wal left beside
 * the new file would be applied to it), and moved back if the swap fails, so
 * a failure leaves the data as it was.
 */
export function finishRestore(dbPath: string, prepared: string): void {
  const aside = `${dbPath}.replaced`
  removeDatabaseFiles(aside)
  const moved: string[] = []
  try {
    for (const suffix of ['', '-wal', '-shm']) {
      if (!existsSync(dbPath + suffix)) continue
      renameSync(dbPath + suffix, aside + suffix)
      moved.push(suffix)
    }
    renameSync(prepared, dbPath)
  } catch (error) {
    for (const suffix of moved) renameSync(aside + suffix, dbPath + suffix)
    throw error
  }
  removeDatabaseFiles(aside)
}

/** Delete a database file and its -wal and -shm companions, if they exist. */
export function removeDatabaseFiles(path: string): void {
  for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(path + suffix, { force: true })
}

/** Keep the `keep` newest `{prefix}….db` files in `dir`; delete the rest. Never throws. */
export function pruneBackups(dir: string, prefix: string, keep: number): void {
  try {
    const files = readdirSync(dir)
      .filter((f) => f.startsWith(prefix) && f.endsWith('.db'))
      .map((f) => ({ path: join(dir, f), at: statSync(join(dir, f)).mtimeMs }))
      .sort((a, b) => b.at - a.at)
    for (const old of files.slice(keep)) rmSync(old.path, { force: true })
  } catch (error) {
    // Old backups left behind only take up space; never fail a backup over it.
    console.error('[backup] could not delete old backups', error)
  }
}

/** Local date and time for file names: 2026-12-15-193012. */
export function fileStamp(at: number): string {
  const d = new Date(at)
  const two = (n: number) => String(n).padStart(2, '0')
  return (
    `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-` +
    `${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`
  )
}

function checkBackup(db: Db): BackupSummary {
  const check = db.prepare('PRAGMA quick_check').get() as { quick_check: string } | undefined
  if (check?.quick_check !== 'ok') throw new Error(`quick_check: ${check?.quick_check}`)

  const { user_version: version } = db.prepare('PRAGMA user_version').get() as {
    user_version: number
  }
  if (version > migrations.length) {
    throw new StintError(
      'backup-too-new',
      'This backup is from a newer version of Stint. Update Stint, then restore it.',
    )
  }
  const tables = db
    .prepare(
      `SELECT COUNT(*) AS n FROM sqlite_master
       WHERE type = 'table' AND name IN ('clients', 'projects', 'sessions')`,
    )
    .get() as { n: number }
  if (version < 1 || tables.n !== 3) throw new Error('not a Stint database')

  const stats = (table: string) =>
    db
      .prepare(
        `SELECT COUNT(*) FILTER (WHERE deleted_at IS NULL) AS n, MAX(updated_at) AS last FROM ${table}`,
      )
      .get() as { n: number; last: number | null }
  const clients = stats('clients')
  const projects = stats('projects')
  const sessions = stats('sessions')
  const changes = [clients.last, projects.last, sessions.last].filter((t) => t !== null)
  return {
    clients: clients.n,
    projects: projects.n,
    sessions: sessions.n,
    lastChangedAt: changes.length > 0 ? Math.max(...changes) : null,
  }
}

/**
 * End a timer left running in a backup copy at `at`, or drop it if it started
 * after that (core's stopLeftover rule for a timer left running at launch).
 * Plain SQL rather than core's session changes: this edits a backup file, which
 * may have an older schema, not the live data. These columns exist in every
 * schema version.
 */
function endRunningSessions(db: Db, at: number, now: number): void {
  const running = 'ended_at IS NULL AND deleted_at IS NULL'
  db.prepare(
    `UPDATE sessions SET ended_at = ?, updated_at = ? WHERE ${running} AND started_at < ?`,
  ).run(at, now, at)
  db.prepare(`UPDATE sessions SET deleted_at = ?, updated_at = ? WHERE ${running}`).run(now, now)
}

/** Fold everything into the main file, so the backup is one self-contained file. */
function settle(db: Db): void {
  db.exec('PRAGMA journal_mode = DELETE')
}

function withDatabase<T>(path: string, fn: (db: Db) => T): T {
  const db = new DatabaseSync(path)
  try {
    return fn(db)
  } finally {
    db.close()
  }
}
