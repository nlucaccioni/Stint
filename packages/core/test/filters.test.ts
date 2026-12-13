// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import {
  filterSessions,
  NO_FILTER,
  parseSessionFilter,
  resolveFilter,
  type SessionFilter,
} from '../src/filters'
import { project, session } from './fixtures'

const projects = [project({ id: 'p1', clientId: 'c1' }), project({ id: 'p2', clientId: 'c2' })]
const batches = new Map([
  ['unpaid', { paidAt: null }],
  ['paid', { paidAt: 5 }],
])
const sessions = [
  session({ id: 'billable' }),
  session({ id: 'non', billable: false }),
  session({ id: 'billed', billingBatchId: 'unpaid' }),
  session({ id: 'paid', projectId: 'p2', billingBatchId: 'paid' }),
]
const ids = (filter: Partial<SessionFilter>) =>
  filterSessions(sessions, { ...NO_FILTER, ...filter }, projects, batches).map((s) => s.id)

describe('filterSessions', () => {
  it('keeps everything with no filter', () => {
    expect(ids({})).toEqual(['billable', 'non', 'billed', 'paid'])
  })

  it('filters by client or project', () => {
    expect(ids({ scope: { kind: 'client', id: 'c2' } })).toEqual(['paid'])
    expect(ids({ scope: { kind: 'project', id: 'p1' } })).toEqual(['billable', 'non', 'billed'])
  })

  it('filters by billing state', () => {
    expect(ids({ billing: 'billable' })).toEqual(['billable', 'billed', 'paid'])
    expect(ids({ billing: 'nonBillable' })).toEqual(['non'])
    expect(ids({ billing: 'unbilled' })).toEqual(['billable', 'non'])
    expect(ids({ billing: 'billed' })).toEqual(['billed'])
    expect(ids({ billing: 'paid' })).toEqual(['paid'])
  })
})

describe('parseSessionFilter', () => {
  it('reads back a stored filter', () => {
    const filter: SessionFilter = { scope: { kind: 'project', id: 'p1' }, billing: 'unbilled' }
    expect(parseSessionFilter(JSON.parse(JSON.stringify(filter)))).toEqual(filter)
    expect(parseSessionFilter(NO_FILTER)).toEqual(NO_FILTER)
  })

  it('drops anything extra', () => {
    expect(
      parseSessionFilter({ scope: { kind: 'all', id: 'x' }, billing: 'paid', more: 1 }),
    ).toEqual({
      scope: { kind: 'all' },
      billing: 'paid',
    })
  })

  it('refuses what is not a filter', () => {
    for (const value of [
      null,
      'unbilled',
      { billing: 'unbilled' },
      { scope: { kind: 'all' }, billing: 'overdue' },
      { scope: { kind: 'client' }, billing: 'all' },
      { scope: { kind: 'project', id: '' }, billing: 'all' },
      { scope: { kind: 'team', id: 't1' }, billing: 'all' },
    ]) {
      expect(parseSessionFilter(value)).toBeNull()
    }
  })
})

describe('resolveFilter', () => {
  const clients = [{ id: 'c1' }]
  const list = [{ id: 'p1' }]

  it('keeps a filter whose client or project exists', () => {
    const byProject: SessionFilter = { scope: { kind: 'project', id: 'p1' }, billing: 'paid' }
    const byClient: SessionFilter = { scope: { kind: 'client', id: 'c1' }, billing: 'all' }
    expect(resolveFilter(byProject, clients, list)).toBe(byProject)
    expect(resolveFilter(byClient, clients, list)).toBe(byClient)
    expect(resolveFilter(NO_FILTER, [], [])).toBe(NO_FILTER)
  })

  it('shows all clients when the client or project is gone, keeping the billing filter', () => {
    expect(
      resolveFilter({ scope: { kind: 'project', id: 'gone' }, billing: 'unbilled' }, clients, list),
    ).toEqual({ scope: { kind: 'all' }, billing: 'unbilled' })
    expect(
      resolveFilter({ scope: { kind: 'client', id: 'p1' }, billing: 'all' }, clients, list),
    ).toEqual(NO_FILTER)
  })
})
