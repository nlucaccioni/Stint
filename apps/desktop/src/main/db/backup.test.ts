// SPDX-License-Identifier: GPL-3.0-or-later
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  KEEP_AUTOMATIC,
  fileStamp,
  finishRestore,
  writeAutomaticBackup,
  prepareRestore,
  pruneBackups,
  writeBackup,
} from './backup'
import { openDatabase, schemaVersion, type Db } from './connection'
import { migrations } from './migrations'
import { getRunningSession, getSession, listSessions } from './sessions'
import { HOUR, T0, addSessions, seeded, session } from './test-fixtures'

let dir: string
let open: Db[]

/** Open with openDatabase and close at the end of the test (Windows can't delete open files). */
function track(db: Db): Db {
  open.push(db)
  return db
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'stint-backup-'))
  open = []
})

afterEach(() => {
  for (const db of open) if (db.isOpen) db.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('writeBackup', () => {
  it('copies everything, including changes still in the write-ahead log', () => {
    const db = track(seeded(join(dir, 'stint.db')))
    expect(existsSync(join(dir, 'stint.db-wal'))).toBe(true)

    const path = join(dir, 'backup.db')
    writeBackup(db, path, T0 + 3 * HOUR)

    const copy = track(openDatabase(path))
    expect(listSessions(copy, { start: 0, end: Number.MAX_SAFE_INTEGER }).map((s) => s.id)).toEqual(
      ['s1', 's2'],
    )
    expect(schemaVersion(copy)).toBe(migrations.length)
  })

  it('saves a running timer as stopped at the moment of the backup, leaving the live one running', () => {
    const db = track(seeded(join(dir, 'stint.db')))
    const path = join(dir, 'backup.db')
    writeBackup(db, path, T0 + 3 * HOUR)

    expect(getRunningSession(db)?.id).toBe('s2')
    const copy = track(openDatabase(path))
    expect(getRunningSession(copy)).toBeNull()
    expect(getSession(copy, 's2')?.endedAt).toBe(T0 + 3 * HOUR)
  })

  it('drops a running timer that started after the backup time', () => {
    const db = track(seeded(join(dir, 'stint.db')))
    const path = join(dir, 'backup.db')
    writeBackup(db, path, T0 + HOUR)

    const copy = track(openDatabase(path))
    expect(getSession(copy, 's2')?.deletedAt).toBe(T0 + HOUR)
  })

  it('writes one self-contained file and replaces an existing one', () => {
    const db = track(seeded(join(dir, 'stint.db')))
    const path = join(dir, 'backup.db')
    writeFileSync(path, 'old file')
    writeBackup(db, path, T0 + 3 * HOUR)

    expect(readdirSync(dir).filter((f) => f.startsWith('backup'))).toEqual(['backup.db'])
    expect(readFileSync(path).subarray(0, 15).toString()).toBe('SQLite format 3')
  })

  it('leaves no temporary file behind when it fails', () => {
    const db = track(seeded(join(dir, 'stint.db')))
    const path = join(dir, 'missing-folder', 'backup.db')
    expect(() => writeBackup(db, path, T0)).toThrow()
    expect(readdirSync(dir).some((f) => f.includes('.tmp'))).toBe(false)
  })
})

describe('prepareRestore', () => {
  it('describes what’s in the backup', () => {
    const db = track(seeded(join(dir, 'stint.db')))
    const backup = join(dir, 'backup.db')
    writeBackup(db, backup, T0 + 3 * HOUR)
    const temp = join(dir, 'restore.db')

    const summary = prepareRestore(backup, temp, Date.now())
    expect(summary).toEqual({
      clients: 1,
      projects: 1,
      sessions: 2,
      lastChangedAt: T0 + 3 * HOUR,
    })
  })

  it('restores a hand-made copy of the data folder, applying its -wal file', () => {
    const db = track(seeded(join(dir, 'stint.db')))
    mkdirSync(join(dir, 'copy'))
    copyFileSync(join(dir, 'stint.db'), join(dir, 'copy', 'stint.db'))
    copyFileSync(join(dir, 'stint.db-wal'), join(dir, 'copy', 'stint.db-wal'))
    const modified = T0 + 5 * HOUR
    utimesSync(join(dir, 'copy', 'stint.db'), modified / 1000, modified / 1000)
    utimesSync(join(dir, 'copy', 'stint.db-wal'), modified / 1000, modified / 1000)
    const temp = join(dir, 'restore.db')

    // The main file alone doesn't have the data yet: it's all in the -wal file.
    mkdirSync(join(dir, 'bare'))
    copyFileSync(join(dir, 'stint.db'), join(dir, 'bare', 'stint.db'))
    expect(() => prepareRestore(join(dir, 'bare', 'stint.db'), temp, Date.now())).toThrow()

    const summary = prepareRestore(join(dir, 'copy', 'stint.db'), temp, Date.now())
    expect(summary.sessions).toBe(2)

    db.close()
    const restored = track(openDatabase(temp))
    expect(getSession(restored, 's2')?.endedAt).toBe(modified)
  })

  it('never changes the original file', () => {
    const db = track(seeded(join(dir, 'stint.db')))
    const backup = join(dir, 'backup.db')
    writeBackup(db, backup, T0 + 3 * HOUR)
    const before = readFileSync(backup)

    prepareRestore(backup, join(dir, 'restore.db'), Date.now())
    expect(readFileSync(backup).equals(before)).toBe(true)
  })

  it('refuses a file that isn’t a Stint database, and cleans up', () => {
    const temp = join(dir, 'restore.db')
    writeFileSync(join(dir, 'notes.db'), 'not a database at all, just some text '.repeat(200))
    expect(() => prepareRestore(join(dir, 'notes.db'), temp, Date.now())).toThrow(
      expect.objectContaining({ code: 'not-a-backup' }),
    )
    expect(existsSync(temp)).toBe(false)

    const other = new DatabaseSync(join(dir, 'other.db'))
    other.exec('CREATE TABLE things (id TEXT); PRAGMA user_version = 1')
    other.close()
    expect(() => prepareRestore(join(dir, 'other.db'), temp, Date.now())).toThrow(
      expect.objectContaining({ code: 'not-a-backup' }),
    )
  })

  it('refuses a backup from a newer version of Stint', () => {
    const db = track(seeded(join(dir, 'stint.db')))
    const backup = join(dir, 'backup.db')
    writeBackup(db, backup, T0 + 3 * HOUR)
    const newer = new DatabaseSync(backup)
    newer.exec(`PRAGMA user_version = ${migrations.length + 1}`)
    newer.close()

    expect(() => prepareRestore(backup, join(dir, 'restore.db'), Date.now())).toThrow(
      expect.objectContaining({ code: 'backup-too-new' }),
    )
  })
})

describe('finishRestore', () => {
  it('puts the backup in place and removes the old database’s -wal and -shm files', () => {
    const live = join(dir, 'stint.db')
    const db = track(seeded(live))
    const backup = join(dir, 'backup.db')
    writeBackup(db, backup, T0 + 3 * HOUR)
    const temp = join(dir, 'restore.db')
    prepareRestore(backup, temp, Date.now())

    // Changes made after the backup must not survive the restore.
    addSessions(db, session({ id: 's3', startedAt: T0 - 5 * HOUR, endedAt: T0 - 4 * HOUR }))
    db.close()
    writeFileSync(`${live}-wal`, 'stale')
    finishRestore(live, temp)

    expect(existsSync(`${live}-wal`)).toBe(false)
    expect(existsSync(temp)).toBe(false)
    const restored = track(openDatabase(live))
    expect(
      listSessions(restored, { start: 0, end: Number.MAX_SAFE_INTEGER }).map((s) => s.id),
    ).toEqual(['s1', 's2'])
  })
})

describe('finishRestore when the swap fails', () => {
  it('puts the old database and its -wal file back', () => {
    const live = join(dir, 'stint.db')
    const db = track(seeded(live))
    // Stop SQLite folding the -wal into stint.db on close, as after a crash.
    db.exec('PRAGMA wal_autocheckpoint = 0')
    const wal = readFileSync(`${live}-wal`)
    db.close()
    writeFileSync(`${live}-wal`, wal)

    expect(() => finishRestore(live, join(dir, 'missing.db'))).toThrow()
    expect(readFileSync(`${live}-wal`).equals(wal)).toBe(true)
    const reopened = track(openDatabase(live))
    expect(getRunningSession(reopened)?.id).toBe('s2')
  })
})

describe('writeAutomaticBackup', () => {
  it('keeps the newest few of a kind across schema versions', () => {
    const db = track(seeded(join(dir, 'stint.db')))
    for (let v = 1; v <= KEEP_AUTOMATIC + 1; v++) {
      const file = join(dir, `before-update-v${v}-old.db`)
      writeFileSync(file, '')
      utimesSync(file, 1_000_000 + v, 1_000_000 + v)
    }
    writeAutomaticBackup(db, dir, { kind: 'before-update', now: T0, detail: 'v9-' })

    const kept = readdirSync(dir).filter((f) => f.startsWith('before-update-'))
    expect(kept).toHaveLength(KEEP_AUTOMATIC)
    expect(kept).toContain(`before-update-v9-${fileStamp(T0)}.db`)
    expect(kept).not.toContain('before-update-v1-old.db')
  })
})

describe('automatic backup before migrating', () => {
  const older = migrations.slice(0, -1)

  /** A database as the previous version of Stint left it. */
  function createOlder(path: string) {
    const db = new DatabaseSync(path)
    for (const migration of older) db.exec(migration)
    db.exec(`PRAGMA user_version = ${older.length}`)
    db.close()
  }

  it('backs up a database before an update changes its schema', () => {
    const path = join(dir, 'stint.db')
    createOlder(path)
    const backups = join(dir, 'Backups')

    track(openDatabase(path, { backup: { dir: backups, lastAliveAt: null } }))
    const files = readdirSync(backups)
    expect(files).toHaveLength(1)
    expect(files[0]).toMatch(new RegExp(`^before-update-v${older.length}-[\\d-]{17}\\.db$`))
    const copy = new DatabaseSync(join(backups, files[0]!))
    expect(schemaVersion(copy)).toBe(older.length)
    copy.close()
  })

  /** Open an older database with a timer a crash left running; return its backup. */
  function backUpCrashed(lastAliveAt: number | null): DatabaseSync {
    const path = join(dir, 'stint.db')
    createOlder(path)
    const old = new DatabaseSync(path)
    old.exec(`INSERT INTO sessions (id, project_id, started_at, ended_at, note, billable, source,
      created_at, updated_at, device_id) VALUES ('s9', 'p1', ${T0}, NULL, '', 1, 'timer', ${T0}, ${T0}, 'dev')`)
    old.close()
    const backups = join(dir, 'Backups')
    track(openDatabase(path, { backup: { dir: backups, lastAliveAt } }))
    const copy = new DatabaseSync(join(backups, readdirSync(backups)[0]!))
    open.push(copy)
    return copy
  }

  it('ends a timer a crash left running at the last heartbeat, not at launch', () => {
    const copy = backUpCrashed(T0 + 2 * HOUR)
    expect(copy.prepare("SELECT ended_at FROM sessions WHERE id = 's9'").get()).toEqual({
      ended_at: T0 + 2 * HOUR,
    })
  })

  it('drops a timer a crash left running when there’s no heartbeat', () => {
    const copy = backUpCrashed(null)
    const row = copy.prepare("SELECT ended_at, deleted_at FROM sessions WHERE id = 's9'").get() as {
      ended_at: number | null
      deleted_at: number | null
    }
    expect(row.ended_at).toBeNull()
    expect(row.deleted_at).not.toBeNull()
  })

  it('doesn’t back up a new database or one that’s already up to date', () => {
    const path = join(dir, 'stint.db')
    const backups = join(dir, 'Backups')
    openDatabase(path, { backup: { dir: backups, lastAliveAt: null } }).close()
    track(openDatabase(path, { backup: { dir: backups, lastAliveAt: null } }))
    expect(existsSync(backups)).toBe(false)
  })

  it('leaves the data unmigrated when the backup fails', () => {
    const path = join(dir, 'stint.db')
    createOlder(path)
    const blocked = join(dir, 'Backups')
    writeFileSync(blocked, 'a file where the folder should be')

    expect(() => openDatabase(path, { backup: { dir: blocked, lastAliveAt: null } })).toThrow(
      /couldn’t back up/,
    )
    const db = new DatabaseSync(path)
    expect(schemaVersion(db)).toBe(older.length)
    db.close()
  })
})

describe('pruneBackups', () => {
  it('keeps the newest backups with the prefix and leaves other files alone', () => {
    for (let i = 0; i < KEEP_AUTOMATIC + 2; i++) {
      const file = join(dir, `before-update-v1-${i}.db`)
      writeFileSync(file, '')
      utimesSync(file, 1_000_000 + i, 1_000_000 + i)
    }
    writeFileSync(join(dir, 'before-restore-1.db'), '')
    writeFileSync(join(dir, 'Stint Backup.db'), '')

    pruneBackups(dir, 'before-update-', KEEP_AUTOMATIC)
    expect(readdirSync(dir).sort()).toEqual([
      'Stint Backup.db',
      'before-restore-1.db',
      'before-update-v1-2.db',
      'before-update-v1-3.db',
      'before-update-v1-4.db',
      'before-update-v1-5.db',
      'before-update-v1-6.db',
    ])
  })
})

describe('fileStamp', () => {
  it('formats local date and time for file names', () => {
    expect(fileStamp(new Date(2026, 11, 5, 7, 4, 9).getTime())).toBe('2026-12-05-070409')
  })
})
