// SPDX-License-Identifier: GPL-3.0-or-later
// "Are you sure?" for deleting a client or project from its ⋯ menu. Recorded time
// is deleted with it; billed time blocks the delete, and Archive is offered.
import { formatClock } from '@stint/core'
import { ConfirmDialog } from '../components/ConfirmDialog'

export interface DeleteTarget {
  kind: 'client' | 'project'
  name: string
  /** For a client: how many projects go with it. */
  projectCount: number
  recordedMs: number
  sessionCount: number
  hasBilledTime: boolean
  onDelete: () => Promise<unknown>
  onArchive: () => Promise<unknown>
}

export function ConfirmDelete({ target, onClose }: { target: DeleteTarget; onClose: () => void }) {
  const { kind, name } = target
  const thenClose = (action: () => Promise<unknown>) => async () => {
    await action()
    onClose()
  }

  if (target.hasBilledTime) {
    return (
      <ConfirmDialog
        title={`Can't delete "${name}"`}
        confirmLabel="Archive"
        onConfirm={thenClose(target.onArchive)}
        onClose={onClose}
      >
        This {kind} has billed time, which belongs to an invoice, so it can't be deleted. Archive it
        instead to hide it.
      </ConfirmDialog>
    )
  }

  const projects =
    kind === 'client' && target.projectCount > 0
      ? ` and its ${target.projectCount} project${target.projectCount === 1 ? '' : 's'}`
      : ''
  const sessions = target.sessionCount
  return (
    <ConfirmDialog
      title={`Delete "${name}"${projects}?`}
      confirmLabel="Delete"
      danger
      onConfirm={thenClose(target.onDelete)}
      onClose={onClose}
    >
      {sessions === 0
        ? "This can't be undone."
        : `${formatClock(target.recordedMs)} of recorded time (${sessions} session${
            sessions === 1 ? '' : 's'
          }) will be deleted too. This can't be undone.`}
    </ConfirmDialog>
  )
}
