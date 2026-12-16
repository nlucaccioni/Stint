// SPDX-License-Identifier: GPL-3.0-or-later
// The Backups card's actions and the restore handoff, with Electron's dialogs,
// relaunch and quit replaced by stand-ins. The database files are real.
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app, dialog } from 'electron'
import { applyPendingRestore, createBackupService, type BackupService } from './backups'
import * as backupFiles from './db/backup'
import { openDatabase, type Db } from './db/connection'
import { getRunningSession, listSessions } from './db/sessions'
import { addSessions, seeded, session, T0, HOUR } from './db/test-fixtures'
import { askOpenPath, askSavePath } from './dialogs'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => 'Documents'), relaunch: vi.fn(), quit: vi.fn() },
  dialog: { showErrorBox: vi.fn() },
  shell: { openPath: vi.fn(async () => '') },
}))
vi.mock('./dialogs', () => ({ askSavePath: vi.fn(), askOpenPath: vi.fn() }))
vi.mock('./db/backup', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./db/backup')>()
  return { ...actual, finishRestore: vi.fn(actual.finishRestore) }
})

const ALL = { start: 0, end: Number.MAX_SAFE_INTEGER }

let dir: string
let dbPath: string
let db: Db
let service: BackupService

beforeEach(() => {
  vi.clearAllMocks()
  dir = mkdtempSync(join(tmpdir(), 'stint-backups-'))
  dbPath = join(dir, 'stint.db')
  db = seeded(dbPath)
  service = createBackupService({ db, dataDir: dir, window: () => null })
})

afterEach(() => {
  if (db.isOpen) db.close()
  rmSync(dir, { recursive: true, force: true })
})

/** Back up the seeded data, then add a session that a restore should undo. */
async function backUpThenChange(): Promise<string> {
  const backup = join(dir, 'Stint Backup.db')
  vi.mocked(askSavePath).mockResolvedValueOnce(backup)
  await service.backUp()
  addSessions(db, session({ id: 's3', startedAt: T0 - 5 * HOUR, endedAt: T0 - 4 * HOUR }))
  return backup
}

/** What restarting Stint does: close, swap in a confirmed backup, open again. */
function restart(): Db {
  db.close()
  applyPendingRestore(dir, dbPath)
  db = openDatabase(dbPath)
  return db
}

const sessionIds = (d: Db) => listSessions(d, ALL).map((s) => s.id)
const restoreFiles = () => readdirSync(dir).filter((f) => f.startsWith('restore-'))

describe('backUp', () => {
  it('writes a backup where the user chose, and returns its path', async () => {
    const path = join(dir, 'Stint Backup.db')
    vi.mocked(askSavePath).mockResolvedValueOnce(path)

    expect(await service.backUp()).toBe(path)
    expect(existsSync(path)).toBe(true)
  })

  it('does nothing when the save dialog is cancelled', async () => {
    vi.mocked(askSavePath).mockResolvedValueOnce(null)
    expect(await service.backUp()).toBeNull()
  })

  it('explains when the backup can’t be written there', async () => {
    vi.mocked(askSavePath).mockResolvedValueOnce(join(dir, 'missing', 'Stint Backup.db'))
    await expect(service.backUp()).rejects.toMatchObject({ code: 'backup-failed' })
  })
})

describe('restore', () => {
  it('replaces the data with the chosen backup once Stint restarts', async () => {
    const backup = await backUpThenChange()
    vi.mocked(askOpenPath).mockResolvedValueOnce(backup)

    expect(await service.choose()).toMatchObject({ clients: 1, projects: 1, sessions: 2 })
    expect(sessionIds(db)).toContain('s3') // nothing changes before Restore Backup
    service.restore()
    expect(app.relaunch).toHaveBeenCalledOnce()
    expect(app.quit).toHaveBeenCalledOnce()

    expect(sessionIds(restart())).toEqual(['s1', 's2'])
    expect(restoreFiles()).toEqual([])
  })

  it('backs up the current data first, so the restore can be undone', async () => {
    const backup = await backUpThenChange()
    vi.mocked(askOpenPath).mockResolvedValueOnce(backup)
    await service.choose()
    service.restore()

    const [undo] = readdirSync(join(dir, 'Backups'))
    expect(undo).toMatch(/^before-restore-/)
    const copy = openDatabase(join(dir, 'Backups', undo!))
    expect(listSessions(copy, ALL).map((s) => s.id)).toContain('s3')
    copy.close()
  })

  it('starts again in the window even if Stint was opened hidden at login', async () => {
    const argv = process.argv
    process.argv = ['stint', '--hidden', '--other']
    try {
      vi.mocked(askOpenPath).mockResolvedValueOnce(await backUpThenChange())
      await service.choose()
      service.restore()
    } finally {
      process.argv = argv
    }
    expect(app.relaunch).toHaveBeenCalledWith({ args: ['--other'] })
  })

  it('refuses to restore before a backup is chosen', () => {
    expect(() => service.restore()).toThrow(expect.objectContaining({ code: 'no-backup' }))
    expect(app.quit).not.toHaveBeenCalled()
  })

  it('doesn’t restore if the current data can’t be backed up first', async () => {
    vi.mocked(askOpenPath).mockResolvedValueOnce(await backUpThenChange())
    await service.choose()
    writeFileSync(join(dir, 'Backups'), 'a file where the folder should be')

    expect(() => service.restore()).toThrow(expect.objectContaining({ code: 'backup-failed' }))
    expect(app.quit).not.toHaveBeenCalled()
    expect(sessionIds(restart())).toContain('s3')
  })

  it('forgets a chosen backup when the dialog is cancelled', async () => {
    vi.mocked(askOpenPath).mockResolvedValueOnce(await backUpThenChange())
    await service.choose()
    service.cancel()

    expect(restoreFiles()).toEqual([])
    expect(() => service.restore()).toThrow(expect.objectContaining({ code: 'no-backup' }))
  })

  it('still restores if the dialog is closed just after Restore Backup', async () => {
    vi.mocked(askOpenPath).mockResolvedValueOnce(await backUpThenChange())
    await service.choose()
    service.restore()
    service.cancel()

    expect(sessionIds(restart())).toEqual(['s1', 's2'])
  })

  it('does nothing when the open dialog is cancelled', async () => {
    vi.mocked(askOpenPath).mockResolvedValueOnce(null)
    expect(await service.choose()).toBeNull()
    expect(restoreFiles()).toEqual([])
  })
})

describe('applyPendingRestore', () => {
  it('drops a backup that was checked but never confirmed', async () => {
    vi.mocked(askOpenPath).mockResolvedValueOnce(await backUpThenChange())
    await service.choose()

    expect(sessionIds(restart())).toContain('s3')
    expect(restoreFiles()).toEqual([])
  })

  it('keeps the data and explains when the swap fails', async () => {
    vi.mocked(askOpenPath).mockResolvedValueOnce(await backUpThenChange())
    await service.choose()
    service.restore()
    vi.mocked(backupFiles.finishRestore).mockImplementationOnce(() => {
      throw new Error('locked')
    })

    const after = restart()
    expect(sessionIds(after)).toContain('s3')
    expect(getRunningSession(after)?.id).toBe('s2')
    expect(dialog.showErrorBox).toHaveBeenCalledWith(
      'Stint couldn’t restore the backup',
      expect.stringContaining('Your data is unchanged.'),
    )
    expect(restoreFiles()).toEqual([])
  })

  it('does nothing on a normal launch', () => {
    expect(sessionIds(restart())).toEqual(['s1', 's2'])
    expect(backupFiles.finishRestore).not.toHaveBeenCalled()
  })
})
