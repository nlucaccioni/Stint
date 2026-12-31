// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, it } from 'vitest'
import type { Session } from '@stint/core'
import { SessionDialog } from '../src/log/SessionDialog'
import { all, client, project, render } from './render'

const clients = [client({ id: 'active' }), client({ id: 'shelved', archived: true })]
const projects = [
  project({ id: 'website', clientId: 'active' }),
  project({ id: 'old-logo', clientId: 'active', archived: true }),
  // Archiving a client doesn't archive its projects.
  project({ id: 'brochure', clientId: 'shelved' }),
]

function offered(session?: Session): (string | undefined)[] {
  render(
    <SessionDialog
      session={session}
      projects={projects}
      clients={clients}
      zone="UTC"
      defaultDate="2026-03-10"
      checkOverlaps={async () => []}
      onCreate={async () => {}}
      onUpdate={async () => {}}
      onSplit={async () => {}}
      onDelete={async () => {}}
      onUnlock={async () => {}}
      batchSessions={[]}
      onClose={() => {}}
    />,
  )
  return all('[role=option]').map((o) => o.textContent?.trim())
}

const session = (projectId: string): Session => ({
  id: 's1',
  createdAt: 0,
  updatedAt: 0,
  deviceId: 'd',
  deletedAt: null,
  projectId,
  startedAt: Date.UTC(2026, 2, 10, 9),
  endedAt: Date.UTC(2026, 2, 10, 10),
  note: '',
  billable: true,
  source: 'manual',
  billingBatchId: null,
  billedRateCents: null,
  billedOverage: false,
})

it('Add Time offers only projects that can take time', () => {
  expect(offered()).toEqual(['website'])
})

it('Edit Time also offers the project the time is on, even if it’s archived', () => {
  expect(offered(session('brochure'))).toEqual(['website', 'brochure'])
})
