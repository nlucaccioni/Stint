// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import { NO_BUDGET } from '../src/budget'
import { StintError } from '../src/errors'
import { deleteProjectSessions, projectSessionsToConvert } from '../src/sessions'
import { projectSummaries } from '../src/summary'
import { HOUR, at, budget, client, ctx, project, session } from './fixtures'

const now = at(2026, 3, 18, 15)
const base = {
  clients: [client()],
  budgets: [],
  now,
  zone: 'America/New_York',
}

describe('projectSummaries', () => {
  it('splits unbilled billable time from everything recorded', () => {
    const summaries = projectSummaries({
      ...base,
      projects: [project(), project({ id: 'empty' })],
      sessions: [
        session({ id: '1', startedAt: at(2026, 3, 1, 9), endedAt: at(2026, 3, 1, 11) }),
        session({
          id: '2',
          billable: false,
          startedAt: at(2026, 3, 2, 9),
          endedAt: at(2026, 3, 2, 10),
        }),
        session({
          id: '3',
          billingBatchId: 'b1',
          startedAt: at(2026, 2, 2, 9),
          endedAt: at(2026, 2, 2, 13),
        }),
        session({ id: '4', startedAt: at(2026, 3, 18, 14), endedAt: null }), // running, 1h so far
        session({
          id: '5',
          deletedAt: 1,
          startedAt: at(2026, 3, 3, 9),
          endedAt: at(2026, 3, 3, 12),
        }),
      ],
    })
    expect(summaries.get('p1')).toMatchObject({
      unbilledMs: 3 * HOUR,
      nonBillableMs: 1 * HOUR,
      recordedMs: 8 * HOUR,
      sessionCount: 4,
      hasBilledTime: true,
      periodMs: null,
      budget: null,
    })
    expect(summaries.get('empty')).toMatchObject({
      unbilledMs: 0,
      recordedMs: 0,
      sessionCount: 0,
      hasBilledTime: false,
    })
  })

  it('includes budget usage', () => {
    const summaries = projectSummaries({
      ...base,
      projects: [project()],
      budgets: [budget({ capMinutes: 600 })],
      sessions: [session()],
    })
    expect(summaries.get('p1')?.budget?.fraction).toBe(0.1)
  })

  it('shows a fixed-fee project’s time in its current period, and none as unbilled', () => {
    const summaries = projectSummaries({
      ...base,
      projects: [project({ billingType: 'fixed' })],
      budgets: [budget({ ...NO_BUDGET, feeCents: 100_000, period: 'month' })],
      sessions: [
        session({ id: '1', startedAt: at(2026, 3, 2, 14), endedAt: at(2026, 3, 2, 16) }),
        session({
          id: '2',
          billable: false,
          startedAt: at(2026, 3, 3, 14),
          endedAt: at(2026, 3, 3, 15),
        }),
        session({ id: '3', startedAt: at(2026, 2, 2, 14), endedAt: at(2026, 2, 2, 20) }), // February
      ],
    })
    expect(summaries.get('p1')).toMatchObject({
      unbilledMs: 0,
      nonBillableMs: 0,
      periodMs: 3 * HOUR,
      recordedMs: 9 * HOUR,
    })
  })
})

describe('deleteProjectSessions', () => {
  const sessions = [
    session({ id: '1' }),
    session({ id: '2', projectId: 'other' }),
    session({ id: '3', deletedAt: 5 }),
  ]

  it('soft-deletes the live sessions of the given projects', () => {
    const changes = deleteProjectSessions(sessions, new Set(['p1']), 'project', ctx(now))
    expect(changes).toEqual([
      { kind: 'update', id: '1', patch: expect.objectContaining({ deletedAt: now }) },
    ])
  })

  it('refuses when any of them is billed', () => {
    const billed = [...sessions, session({ id: '4', billingBatchId: 'b1' })]
    try {
      deleteProjectSessions(billed, new Set(['p1']), 'client', ctx(now))
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(StintError)
      expect((e as StintError).code).toBe('has-billed-time')
      expect((e as StintError).message).toContain('client')
    }
  })
})

describe('projectSessionsToConvert', () => {
  const sessions = [
    session({ id: '1' }),
    session({ id: '2', endedAt: null }),
    session({ id: '3', billable: false }),
    session({ id: '4', billingBatchId: 'b1' }),
    session({ id: '5', deletedAt: 5 }),
    session({ id: '6', projectId: 'other' }),
    session({ id: '7', billable: false, billingBatchId: 'b1' }),
  ]
  const ids = (list: { id: string }[]) => list.map((s) => s.id)

  it('to non-billable: the project’s unbilled billable sessions, running included', () => {
    expect(ids(projectSessionsToConvert(sessions, 'p1', false))).toEqual(['1', '2'])
  })

  it('to billable: the project’s unbilled non-billable sessions', () => {
    expect(ids(projectSessionsToConvert(sessions, 'p1', true))).toEqual(['3'])
  })
})
