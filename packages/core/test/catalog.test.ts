// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import { NO_BUDGET } from '../src/budget'
import {
  budgetChange,
  clientPatch,
  currencyChange,
  newClient,
  newProject,
  projectPatch,
} from '../src/catalog'
import { budget, ctx, project, session } from './fixtures'

const now = 1_000

function code(fn: () => unknown): string | undefined {
  try {
    fn()
  } catch (e) {
    return (e as { code?: string }).code
  }
  return undefined
}

const clientInput = { name: '  Acme  ', color: '#3366CC', hourlyRateCents: 10_000, currency: 'USD' }
const projectInput = {
  clientId: 'c1',
  name: 'Website',
  hourlyRateCents: null,
  billableByDefault: true,
}

describe('newClient', () => {
  it('creates a normalized client with sync fields', () => {
    expect(newClient(clientInput, ctx(now), 'k')).toEqual({
      id: 'new-1',
      createdAt: now,
      updatedAt: now,
      deviceId: 'dev-A',
      deletedAt: null,
      name: 'Acme',
      sortKey: 'k',
      color: '#3366cc',
      hourlyRateCents: 10_000,
      currency: 'USD',
      archived: false,
    })
  })

  it.each([
    [{ name: '   ' }, 'invalid-name'],
    [{ name: 'x'.repeat(101) }, 'invalid-name'],
    [{ color: 'blue' }, 'invalid-color'],
    [{ color: '#fff' }, 'invalid-color'],
    [{ hourlyRateCents: -1 }, 'invalid-rate'],
    [{ hourlyRateCents: 1.5 }, 'invalid-rate'],
    [{ currency: 'usd' }, 'invalid-currency'],
    [{ currency: 'ZZZ' }, 'invalid-currency'],
  ])('rejects %j', (override, expected) => {
    expect(code(() => newClient({ ...clientInput, ...override }, ctx(now)))).toBe(expected)
  })

  it('allows no rate', () => {
    expect(
      newClient({ ...clientInput, hourlyRateCents: null }, ctx(now)).hourlyRateCents,
    ).toBeNull()
  })
})

describe('clientPatch', () => {
  it('validates and stamps only the fields given', () => {
    expect(clientPatch({ name: ' New ', archived: true }, ctx(now))).toEqual({
      name: 'New',
      archived: true,
      updatedAt: now,
      deviceId: 'dev-A',
    })
  })

  it('can clear the rate', () => {
    expect(clientPatch({ hourlyRateCents: null }, ctx(now))).toMatchObject({
      hourlyRateCents: null,
    })
  })

  it('rejects invalid fields', () => {
    expect(code(() => clientPatch({ color: 'red' }, ctx(now)))).toBe('invalid-color')
  })
})

describe('projects', () => {
  it('creates a project that inherits the client rate by default', () => {
    expect(newProject(projectInput, ctx(now))).toMatchObject({
      project: {
        id: 'new-1',
        clientId: 'c1',
        name: 'Website',
        hourlyRateCents: null,
        billableByDefault: true,
        archived: false,
        billingType: 'hourly',
      },
      budget: null,
    })
  })

  it('creates a budget record covering all the project’s time', () => {
    const terms = { ...NO_BUDGET, capMinutes: 600 }
    expect(newProject({ ...projectInput, budget: terms }, ctx(now)).budget).toEqual({
      id: 'new-2',
      projectId: 'new-1',
      startsAt: 0,
      ...terms,
      createdAt: now,
      updatedAt: now,
      deviceId: 'dev-A',
      deletedAt: null,
    })
  })

  it('needs a fee for a fixed-fee project', () => {
    const fixed = { ...projectInput, billingType: 'fixed' as const }
    expect(code(() => newProject(fixed, ctx(now)))).toBe('invalid-budget')
    const { project: p, budget: b } = newProject(
      { ...fixed, budget: { ...NO_BUDGET, feeCents: 100_000 } },
      ctx(now),
    )
    expect(p.billingType).toBe('fixed')
    expect(b?.feeCents).toBe(100_000)
  })

  it('validates an own rate', () => {
    expect(code(() => newProject({ ...projectInput, hourlyRateCents: -5 }, ctx(now)))).toBe(
      'invalid-rate',
    )
  })

  it('patches only the given fields', () => {
    expect(projectPatch({ billableByDefault: false }, ctx(now))).toEqual({
      billableByDefault: false,
      updatedAt: now,
      deviceId: 'dev-A',
    })
  })
})

describe('budgetChange', () => {
  const current = budget({ capMinutes: 600 })

  it('updates the current record in place', () => {
    expect(
      budgetChange('p1', 'hourly', current, { ...NO_BUDGET, capMinutes: 900 }, ctx(now)),
    ).toEqual({
      kind: 'update',
      id: 'bud1',
      patch: { ...NO_BUDGET, capMinutes: 900, updatedAt: now, deviceId: 'dev-A' },
    })
  })

  it('clears the current record when the budget is removed', () => {
    expect(budgetChange('p1', 'hourly', current, null, ctx(now))).toMatchObject({
      kind: 'update',
      patch: NO_BUDGET,
    })
  })

  it('adds a record when the project has none, and nothing for no budget', () => {
    expect(
      budgetChange('p1', 'hourly', null, { ...NO_BUDGET, capMinutes: 60 }, ctx(now)),
    ).toMatchObject({ kind: 'insert', budget: { projectId: 'p1', startsAt: 0, capMinutes: 60 } })
    expect(budgetChange('p1', 'hourly', null, null, ctx(now))).toBeNull()
  })

  it('needs a fee when a project becomes fixed-fee, even if the budget isn’t edited', () => {
    expect(code(() => budgetChange('p1', 'fixed', current, undefined, ctx(now)))).toBe(
      'invalid-budget',
    )
    expect(budgetChange('p1', 'fixed', budget({ feeCents: 5000 }), undefined, ctx(now))).toBeNull()
  })
})

describe('currencyChange', () => {
  const acme = { name: 'Acme', currency: 'USD' }
  const projects = [
    project({ id: 'p1', hourlyRateCents: 8_550 }),
    project({ id: 'p2', hourlyRateCents: null }),
    project({ id: 'p3' }),
  ]
  const budgets = [
    budget({ id: 'b2', projectId: 'p2', capCents: 500_000 }),
    budget({ id: 'b3', projectId: 'p3', feeCents: 3 }),
    budget({ id: 'other', projectId: 'elsewhere', capCents: 500_000 }),
  ]
  const none = { projects: [], budgets: [] }

  it('is refused while the client has billed time', () => {
    const billed = [session({ projectId: 'p1', billingBatchId: 'b1', billedRateCents: 8_550 })]
    expect(code(() => currencyChange(acme, 'EUR', projects, budgets, billed, ctx(now)))).toBe(
      'has-billed-time',
    )
  })

  it('ignores billed time on other clients and deleted sessions', () => {
    const sessions = [
      session({ projectId: 'other', billingBatchId: 'b1' }),
      session({ projectId: 'p1', billingBatchId: 'b2', deletedAt: 1 }),
    ]
    expect(currencyChange(acme, 'EUR', projects, budgets, sessions, ctx(now))).toEqual(none)
  })

  it('changes nothing between currencies with the same minor units', () => {
    expect(currencyChange(acme, 'EUR', projects, budgets, [], ctx(now))).toEqual(none)
  })

  it('keeps rates, money caps and fees as typed when the minor units differ', () => {
    const stamp = { updatedAt: now, deviceId: 'dev-A' }
    expect(currencyChange(acme, 'JPY', projects, budgets, [], ctx(now))).toEqual({
      projects: [{ id: 'p1', patch: { hourlyRateCents: 86, ...stamp } }],
      budgets: [
        { id: 'b2', patch: { capCents: 5_000, ...stamp } },
        // Amounts stay above zero.
        { id: 'b3', patch: { feeCents: 1, ...stamp } },
      ],
    })
    const yen = { name: 'Acme', currency: 'JPY' }
    expect(
      currencyChange(yen, 'USD', [project({ id: 'p', hourlyRateCents: 9_000 })], [], [], ctx(now))
        .projects,
    ).toEqual([{ id: 'p', patch: { hourlyRateCents: 900_000, ...stamp } }])
  })

  it('rejects an unknown currency', () => {
    expect(code(() => currencyChange(acme, 'XXQ', projects, budgets, [], ctx(now)))).toBe(
      'invalid-currency',
    )
  })
})
