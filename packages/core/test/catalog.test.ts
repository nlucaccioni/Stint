// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import { NO_BUDGET } from '../src/budget'
import {
  budgetChange,
  canTakeTime,
  countEarlierTime,
  restartBudget,
  type BudgetRestart,
  clientPatch,
  currencyChange,
  newClient,
  newProject,
  projectPatch,
} from '../src/catalog'
import { at, budget, ctx, project, session } from './fixtures'
import type { Budget, BudgetTerms } from '../src/types'

const now = 1_000

describe('canTakeTime', () => {
  it('needs the project and its client to be unarchived', () => {
    const [active, archived] = [{ archived: false }, { archived: true }]
    expect(canTakeTime(active, active)).toBe(true)
    expect(canTakeTime(archived, active)).toBe(false)
    expect(canTakeTime(active, archived)).toBe(false)
  })
})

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
  // Wednesday 16 December 2026, noon (UTC, so periods are easy to read).
  const today = at(2026, 12, 16, 12)
  const dec1 = at(2026, 12, 1)
  const monthly = budget({ capMinutes: 1200, period: 'month', resetDay: 1 })
  const change = (
    current: Budget | null,
    terms: BudgetTerms | null | undefined,
    more: {
      billingType?: 'hourly' | 'fixed'
      billingTypeChanged?: boolean
      countEarlierTime?: boolean
    } = {},
  ) =>
    budgetChange(
      {
        projectId: 'p1',
        billingType: more.billingType ?? 'hourly',
        billingTypeChanged: more.billingTypeChanged ?? false,
        countEarlierTime: more.countEarlierTime,
        current,
        terms,
        zone: 'UTC',
        billedUntil: 0,
      },
      ctx(today),
    )

  it('gives a project’s first budget a record covering all its time', () => {
    expect(change(null, { ...NO_BUDGET, capMinutes: 60 })).toMatchObject({
      kind: 'insert',
      budget: { projectId: 'p1', startsAt: 0, capMinutes: 60 },
    })
    expect(change(null, null)).toBeNull()
  })

  it('starts a first budget that comes with a switch to fixed-fee from now, not all time', () => {
    const fee = { ...NO_BUDGET, feeCents: 300_000 }
    expect(change(null, fee, { billingType: 'fixed', billingTypeChanged: true })).toMatchObject({
      kind: 'insert',
      budget: { startsAt: today, feeCents: 300_000 },
    })
    const retainer = { ...fee, period: 'month', capMinutes: 600 } as const
    expect(
      change(null, retainer, { billingType: 'fixed', billingTypeChanged: true }),
    ).toMatchObject({ kind: 'insert', budget: { startsAt: dec1 } })
  })

  it('can count the time already tracked when switching to a one-off fee', () => {
    const fee = { ...NO_BUDGET, feeCents: 300_000, capMinutes: 600 }
    const switching = {
      billingType: 'fixed',
      billingTypeChanged: true,
      countEarlierTime: true,
    } as const
    // An hours budget becomes the fee's budget, keeping its start.
    const hours = budget({ startsAt: at(2026, 10, 3), capMinutes: 600 })
    expect(change(hours, fee, switching)).toMatchObject({
      kind: 'update',
      id: 'bud1',
      patch: { feeCents: 300_000 },
    })
    expect(change(null, fee, switching)).toMatchObject({ kind: 'insert', budget: { startsAt: 0 } })
    // Not from a rolling budget: its periods aren't one budget to carry on.
    expect(change(monthly, fee, switching)).toMatchObject({
      kind: 'insert',
      budget: { startsAt: today },
    })
  })

  it('saves nothing when the terms are unchanged', () => {
    expect(change(monthly, { ...monthly })).toBeNull()
  })

  it('applies a rolling budget’s new cap from the start of the current period', () => {
    expect(change(monthly, { ...monthly, capMinutes: 1500 })).toMatchObject({
      kind: 'insert',
      budget: { startsAt: dec1, capMinutes: 1500, period: 'month' },
    })
  })

  it('updates a rolling record that already starts in the current period', () => {
    const fromDec1 = { ...monthly, startsAt: dec1 }
    expect(change(fromDec1, { ...monthly, capMinutes: 1500 })).toEqual({
      kind: 'update',
      id: 'bud1',
      patch: {
        ...NO_BUDGET,
        capMinutes: 1500,
        period: 'month',
        updatedAt: today,
        deviceId: 'dev-A',
      },
    })
  })

  it('starts a new record at the current period’s start under a new reset day', () => {
    // Reset on the 15th: the current period started yesterday-but-one, on 15 December.
    expect(change(monthly, { ...monthly, resetDay: 15 })).toMatchObject({
      kind: 'insert',
      budget: { startsAt: at(2026, 12, 15), resetDay: 15 },
    })
  })

  it('updates a total budget in place', () => {
    const total = budget({ capMinutes: 600, startsAt: at(2026, 6, 1) })
    expect(change(total, { ...NO_BUDGET, capMinutes: 900 })).toMatchObject({
      kind: 'update',
      patch: { capMinutes: 900 },
    })
  })

  it('keeps history when a budget is removed', () => {
    // Rolling: an empty record from the period's start. Total: from now.
    expect(change(monthly, null)).toMatchObject({
      kind: 'insert',
      budget: { startsAt: dec1, capMinutes: null, capCents: null },
    })
    expect(change(budget({ capMinutes: 600 }), null)).toMatchObject({
      kind: 'insert',
      budget: { startsAt: today, capMinutes: null },
    })
  })

  it('starts a new record when the period type changes', () => {
    expect(change(budget({ capMinutes: 600 }), { ...monthly })).toMatchObject({
      kind: 'insert',
      budget: { startsAt: dec1, period: 'month' },
    })
    expect(change(monthly, { ...NO_BUDGET, capMinutes: 600 })).toMatchObject({
      kind: 'insert',
      budget: { startsAt: today, period: 'total' },
    })
  })

  it('starts a new record when the project becomes fixed-fee, so the fee counts from then', () => {
    const fee = { ...NO_BUDGET, feeCents: 300_000 }
    expect(
      change(budget({ capMinutes: 600 }), fee, { billingType: 'fixed', billingTypeChanged: true }),
    ).toMatchObject({ kind: 'insert', budget: { startsAt: today, feeCents: 300_000 } })
  })

  it('never starts a record before the current one', () => {
    // A total budget restarted today, switched to monthly: the current record changes.
    const restarted = budget({ capMinutes: 600, startsAt: today - 1000 })
    expect(change(restarted, { ...monthly })).toMatchObject({ kind: 'update' })
  })

  it('needs a fee when a project becomes fixed-fee, even if the budget isn’t edited', () => {
    expect(
      code(() => change(budget({ capMinutes: 600 }), undefined, { billingType: 'fixed' })),
    ).toBe('invalid-budget')
    expect(change(budget({ feeCents: 5000 }), undefined, { billingType: 'fixed' })).toBeNull()
  })
})

describe('restartBudget', () => {
  const total = budget({ capMinutes: 600, startsAt: 5 })
  const restart = (
    current: Budget | null,
    changes: BudgetRestart,
    billingType: 'hourly' | 'fixed' = 'hourly',
  ) => restartBudget({ projectId: 'p1', billingType, current, changes }, ctx(now))
  const cap = (capMinutes: number | null, feeCents: number | null = null) => ({
    capMinutes,
    capCents: null,
    feeCents,
  })

  it('starts a one-off budget again from now, with new terms', () => {
    expect(restart(total, cap(900))).toMatchObject({
      id: 'new-1',
      projectId: 'p1',
      startsAt: now,
      capMinutes: 900,
      period: 'total',
    })
  })

  it('only restarts a one-off budget, into one with a cap or fee', () => {
    const monthly = budget({ capMinutes: 600, period: 'month' })
    expect(code(() => restart(monthly, cap(600)))).toBe('invalid-budget')
    expect(code(() => restart(null, cap(600)))).toBe('invalid-budget')
    expect(code(() => restart(total, cap(null)))).toBe('invalid-budget')
    // An hourly project's dormant fee alone isn't a budget to restart.
    expect(code(() => restart(budget({ feeCents: 5000 }), cap(600)))).toBe('invalid-budget')
  })

  it('keeps a fixed-fee project’s fee required', () => {
    const fixed = budget({ feeCents: 100_000, capMinutes: 600 })
    expect(code(() => restart(fixed, cap(600, null), 'fixed'))).toBe('invalid-budget')
    expect(restart(fixed, cap(600, 120_000), 'fixed').feeCents).toBe(120_000)
  })
})

describe('countEarlierTime', () => {
  const oct3 = at(2026, 10, 3)
  const dec17 = at(2026, 12, 17)
  const hours = budget({ id: 'hours', startsAt: oct3, capMinutes: 600 })
  const fee = budget({ id: 'fee', startsAt: dec17, feeCents: 300_000, capMinutes: 600 })
  const merge = (records: Budget[], billingType: 'hourly' | 'fixed' = 'fixed') =>
    countEarlierTime(records, billingType, ctx(at(2026, 12, 18)))

  it('moves the budget’s start back and removes the one-off budget before it', () => {
    expect(merge([hours, fee])).toEqual([
      expect.objectContaining({
        kind: 'update',
        id: 'fee',
        patch: expect.objectContaining({ startsAt: oct3 }),
      }),
      expect.objectContaining({
        kind: 'update',
        id: 'hours',
        patch: expect.objectContaining({ deletedAt: at(2026, 12, 18) }),
      }),
    ])
  })

  it('counts from the project’s first time when nothing came before', () => {
    expect(merge([fee])).toEqual([
      expect.objectContaining({ id: 'fee', patch: expect.objectContaining({ startsAt: 0 }) }),
    ])
  })

  it('applies only to a one-off budget that follows a one-off budget or none', () => {
    const monthly = budget({ id: 'm', startsAt: oct3, capMinutes: 600, period: 'month' })
    const ended = budget({ id: 'e', startsAt: oct3 })
    expect(code(() => merge([monthly, fee]))).toBe('invalid-budget')
    expect(code(() => merge([ended, fee]))).toBe('invalid-budget')
    expect(code(() => merge([{ ...fee, period: 'month' }]))).toBe('invalid-budget')
    expect(code(() => merge([{ ...fee, startsAt: 0 }]))).toBe('invalid-budget')
    expect(code(() => merge([]))).toBe('invalid-budget')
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
