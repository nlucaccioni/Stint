// SPDX-License-Identifier: GPL-3.0-or-later
// Back up all of Stint's data to one file, or restore one (SPEC.md §6 Backups).
import { useState } from 'react'
import { Button, Card, Dialog } from '@stint/ui'
import type { BackupSummary } from '../../shared/api'
import { api } from './api'
import styles from './BackupSettings.module.css'
import settingsStyles from './ShortcutSettings.module.css'

export function BackupSettings() {
  const [savedName, setSavedName] = useState<string | null>(null)
  const [restoring, setRestoring] = useState<BackupSummary | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function run(action: () => Promise<void>) {
    setError(null)
    setBusy(true)
    action()
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false))
  }

  const backUp = () =>
    run(async () => {
      const result = await api.backUp()
      if (result.saved) setSavedName(result.fileName)
    })

  const choose = () =>
    run(async () => {
      setSavedName(null)
      setRestoring(await api.chooseBackupToRestore())
    })

  function cancel() {
    setRestoring(null)
    void api.cancelRestore()
  }

  // On success Stint quits and starts again, so this page goes away.
  const restore = () => run(() => api.restoreBackup())

  return (
    <Card title="Backups">
      <p className={settingsStyles.intro}>
        Save all your clients, projects, time and billing in one file. Stint also backs up
        automatically before an update changes how your data is stored.
      </p>
      <div className={settingsStyles.buttons}>
        <Button disabled={busy} onClick={backUp}>
          Back Up…
        </Button>
        <Button disabled={busy} onClick={choose}>
          Restore…
        </Button>
        <Button variant="ghost" onClick={() => void api.showAutomaticBackups()}>
          Show Automatic Backups
        </Button>
      </div>
      {savedName && (
        <p className={styles.saved} role="status">
          Backed up to {savedName}.
          <Button size="sm" variant="ghost" onClick={() => void api.showBackupFile()}>
            Show in Folder
          </Button>
        </p>
      )}
      {error && !restoring && (
        <p className={settingsStyles.problem} role="alert">
          {error}
        </p>
      )}
      {restoring && (
        <Dialog title="Restore Backup?" onClose={cancel}>
          <div className={styles.body}>
            <p>{describeRestore(restoring)}</p>
            <p>
              Your current data is backed up first, so you can undo this by restoring that. Stint
              restarts to finish.
            </p>
            {error && (
              <p className={settingsStyles.problem} role="alert">
                {error}
              </p>
            )}
            <div className={styles.actions}>
              <Button onClick={cancel}>Cancel</Button>
              <Button variant="danger" disabled={busy} onClick={restore}>
                Restore Backup
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </Card>
  )
}

function describeRestore(b: BackupSummary): string {
  const when =
    b.lastChangedAt === null
      ? ''
      : `, last changed ${new Date(b.lastChangedAt).toLocaleString(undefined, {
          dateStyle: 'medium',
          timeStyle: 'short',
        })}`
  const counts = [
    count(b.clients, 'client'),
    count(b.projects, 'project'),
    count(b.sessions, 'session'),
  ].join(', ')
  return `This replaces all of Stint’s data with the backup${when}: ${counts}.`
}

function count(n: number, noun: string): string {
  return `${n.toLocaleString()} ${noun}${n === 1 ? '' : 's'}`
}
