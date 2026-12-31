// SPDX-License-Identifier: GPL-3.0-or-later
// The Time tab's dialogs for ticked sessions: Move to Project… and Delete.
import { useState } from 'react'
import { canTakeTime, formatClock, type Client, type Project } from '@stint/core'
import { Button } from '../components/Button'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { Dialog } from '../components/Dialog'
import { Field } from '../components/Field'
import { Select, type SelectOption } from '../components/Select'
import { ErrorNote } from '../components/ErrorNote'
import { useSubmit } from '../components/useSubmit'
import styles from '../components/Form.module.css'

const sessionCount = (n: number) => `${n} ${n === 1 ? 'Session' : 'Sessions'}`

interface BulkDialogProps {
  count: number
  onClose: () => void
}

export function BulkMove(
  props: BulkDialogProps & {
    projects: readonly Project[]
    clients: readonly Client[]
    onMove: (projectId: string) => Promise<void>
  },
) {
  const { saving, error, run } = useSubmit()
  const options: SelectOption<string>[] = props.clients.flatMap((c) =>
    props.projects
      .filter((p) => p.clientId === c.id && canTakeTime(p, c))
      .map((p) => ({ value: p.id, label: p.name, group: c.name })),
  )
  const [projectId, setProjectId] = useState(options[0]?.value ?? '')

  return (
    <Dialog title={`Move ${sessionCount(props.count)}`} onClose={props.onClose}>
      <div className={styles.form}>
        <Field label="Project">
          <Select value={projectId} options={options} onChange={setProjectId} />
        </Field>
        <ErrorNote message={error} />
        <div className={styles.actions}>
          <Button variant="secondary" onClick={props.onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={saving || !projectId}
            onClick={() => void run(() => props.onMove(projectId))}
          >
            Move
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

export function BulkDelete(props: BulkDialogProps & { ms: number; onDelete: () => Promise<void> }) {
  return (
    <ConfirmDialog
      title={`Delete ${sessionCount(props.count)}?`}
      confirmLabel="Delete"
      danger
      onConfirm={props.onDelete}
      onClose={props.onClose}
    >
      {formatClock(props.ms)} of recorded time will be deleted. This can&apos;t be undone.
    </ConfirmDialog>
  )
}
