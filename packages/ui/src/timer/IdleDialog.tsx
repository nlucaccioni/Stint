// SPDX-License-Identifier: GPL-3.0-or-later
// Shown when the user comes back after being away while a timer ran.
import { formatClock, toLocalParts, type IdleChoice } from '@stint/core'
import { Button } from '../components/Button'
import { Dialog } from '../components/Dialog'
import { useSubmit } from '../components/useSubmit'
import { ErrorNote } from '../components/ErrorNote'
import styles from './IdleDialog.module.css'

export interface IdleDialogProps {
  idleStartedAt: number
  returnedAt: number
  projectName: string
  zone: string
  onChoose: (choice: IdleChoice) => Promise<unknown>
}

export function IdleDialog(props: IdleDialogProps) {
  const { saving: busy, error, run } = useSubmit()
  const from = toLocalParts(props.idleStartedAt, props.zone).time
  const to = toLocalParts(props.returnedAt, props.zone).time

  const choose = (choice: IdleChoice) =>
    run(async () => {
      await props.onChoose(choice)
    })

  return (
    // Closing without choosing (Escape) keeps the time, the option that loses nothing.
    <Dialog title="You Were Away" onClose={() => void choose('keep')}>
      <p className={styles.body}>
        From {from} to {to} ({formatClock(props.returnedAt - props.idleStartedAt)}), while the timer
        for <strong>{props.projectName}</strong> kept running.
      </p>
      <ErrorNote message={error} />
      <div className={styles.choices}>
        <Button variant="primary" disabled={busy} onClick={() => void choose('keep')}>
          Keep the Time
        </Button>
        <Button disabled={busy} onClick={() => void choose('discard-continue')}>
          Discard It, Keep Timing
        </Button>
        <Button disabled={busy} onClick={() => void choose('discard')}>
          Discard It and Stop
        </Button>
      </div>
    </Dialog>
  )
}
