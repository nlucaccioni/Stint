// SPDX-License-Identifier: GPL-3.0-or-later
// Opens the SQLite database using Node's built-in `node:sqlite` module (bundled
// with Electron). Calls are synchronous: simple to reason about, and fast because
// the database is a local file.
import { DatabaseSync } from 'node:sqlite'
import { writeAutomaticBackup } from './backup'
import { migrations } from './migrations'

export type Db = DatabaseSync

export interface OpenOptions {
  /** Back up an existing database before migrating it (SPEC.md §6 Backups). */
  backup?: {
    dir: string
    /**
     * When Stint was last known running (the heartbeat). A timer a crash left
     * running ends there in the backup, as it will in the live data.
     */
    lastAliveAt: number | null
  }
}

/** Open (or create) the database at `path` and bring its schema up to date. Use ':memory:' in tests. */
export function openDatabase(path: string, options: OpenOptions = {}): Db {
  const db = new DatabaseSync(path)
  try {
    // WAL: writes don't block reads and a crash can't corrupt the file.
    db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA synchronous = NORMAL')
    db.exec('PRAGMA busy_timeout = 5000')
    migrate(db, options)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export function schemaVersion(db: Db): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number }
  return row.user_version
}

function migrate(db: Db, options: OpenOptions): void {
  const current = schemaVersion(db)
  if (current > migrations.length) {
    // Opened by a newer version of Stint; don't risk writing to a schema we don't know.
    throw new Error(
      `Database schema v${current} is newer than this app supports (v${migrations.length}). Update Stint.`,
    )
  }
  // An update is about to change how existing data is stored: keep a copy of it
  // as it was first. If that fails, stop here and leave the data untouched.
  const { backup } = options
  if (current > 0 && current < migrations.length && backup) {
    const now = Date.now()
    try {
      writeAutomaticBackup(db, backup.dir, {
        kind: 'before-update',
        now,
        detail: `v${current}-`,
        // No heartbeat: drop the timer, as stopLeftover does.
        runningEndsAt: Math.min(backup.lastAliveAt ?? 0, now),
      })
    } catch (error) {
      throw new Error(
        `Stint couldn’t back up your data before updating it, so it left the data unchanged. ${String(error)}`,
        { cause: error },
      )
    }
  }
  for (let version = current + 1; version <= migrations.length; version++) {
    transaction(db, () => {
      db.exec(migrations[version - 1]!)
      db.exec(`PRAGMA user_version = ${version}`)
    })
  }
}

/**
 * Run `fn` atomically: either every write inside it is saved, or (if it throws) none are.
 * IMMEDIATE takes the write lock up front, so the reads inside see a stable state.
 */
export function transaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (error) {
    // SQLite may already have rolled back (e.g. after a disk-full error); then
    // ROLLBACK itself fails, and that failure would hide the real one.
    try {
      db.exec('ROLLBACK')
    } catch {
      // Already rolled back.
    }
    throw error
  }
}
