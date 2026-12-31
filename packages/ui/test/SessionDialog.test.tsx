// SPDX-License-Identifier: GPL-3.0-or-later
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { Session } from '@stint/core'
import { SessionDialog } from '../src/log/SessionDialog'
import { all, client, click, project, render } from './render'

const clients = [client({ id: 'active' }), client({ id: 'shelved', archived: true })]
const projects = [
  project({ id: 'website', clientId: 'active' }),
  project({ id: 'old-logo', clientId: 'active', archived: true }),
  // Archiving a client doesn't archive its projects.
  project({ id: 'brochure', clientId: 'shelved' }),
]

function open(session?: Session) {
  const actions = { onDelete: vi.fn(async () => {}), onUnlock: vi.fn(async () => {}) }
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
      {...actions}
      batchSessions={[]}
      onClose={() => {}}
    />,
  )
  return actions
}

const offered = () => all('[role=option]').map((o) => o.textContent?.trim())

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
  open()
  expect(offered()).toEqual(['website'])
})

it('Edit Time also offers the project the time is on, even if it’s archived', () => {
  open(session('brochure'))
  expect(offered()).toEqual(['website', 'brochure'])
})

const question = () => all('[role=alert]').map((e) => e.querySelector('span')?.textContent)

it('Delete Session asks first, and Keep backs out', async () => {
  const { onDelete } = open(session('website'))
  click('Delete Session…')
  expect(question()).toEqual(["Delete this time entry? This can't be undone."])
  click('Keep')
  expect(question()).toEqual([])
  expect(onDelete).not.toHaveBeenCalled()
  click('Delete Session…')
  await act(async () => click('Delete'))
  expect(onDelete).toHaveBeenCalledWith('s1')
})

it('a billed session is read-only until unlocked, which asks first', async () => {
  const { onUnlock } = open({ ...session('website'), billingBatchId: 'b1' })
  expect(offered()).toEqual([])
  click('Unlock to Edit…')
  expect(question()).toEqual(['Remove this session from its batch?'])
  await act(async () => click('Unlock'))
  expect(onUnlock).toHaveBeenCalledWith('s1')
})
