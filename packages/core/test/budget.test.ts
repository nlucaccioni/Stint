// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import {
  earlierTime,
  timeInCurrentBudget,
  NO_BUDGET,
  assertBudgetHasRate,
  budgetAt,
  budgetHistory,
  budgetRange,
  budgetUsage,
  isoToWeekStartDay,
  parseHours,
  toHoursInput,
  validBudgetTerms,
  weekStartDayToIso,
} from '../src/budget'
import { StintError } from '../src/errors'
import { hourlyBilling, hourlyDuration } from '../src/overage'
import { ALL_TIME_RANGE } from '../src/ranges'
import type { BudgetTerms } from '../src/types'
import { HOUR, at, budget, client, project, session } from './fixtures'

const NY = 'America/New_York'

function code(fn: () => unknown): string | undefined {
  try {
    fn()
  } catch (e) {
    if (e instanceof StintError) return e.code
    throw e
  }
}

const hours = (h: number, period: BudgetTerms['period'] = 'total', resetDay = 1): BudgetTerms => ({
  ...NO_BUDGET,
  capMinutes: h * 60,
  period,
  resetDay,
})

describe('validBudgetTerms', () => {
  it('keeps an hours or money cap on an hourly project', () => {
    expect(validBudgetTerms(hours(20), 'hourly')).toEqual(hours(20))
    const money = { ...NO_BUDGET, capCents: 500_000, period: 'month', resetDay: 15 } as const
    expect(validBudgetTerms(money, 'hourly')).toEqual(money)
  })

  it('is NO_BUDGET for null on an hourly project', () => {
    expect(validBudgetTerms(null, 'hourly')).toEqual(NO_BUDGET)
  })

  it('ignores the reset day for a budget over the whole stretch', () => {
    expect(validBudgetTerms(hours(5, 'total', 40), 'hourly').resetDay).toBe(1)
  })

  it('keeps a weekday (1–7) for a weekly budget', () => {
    expect(validBudgetTerms(hours(5, 'week', 7), 'hourly').resetDay).toBe(7)
  })

  it('keeps a fee on an hourly project, so switching back to fixed restores it', () => {
    const terms = { ...NO_BUDGET, feeCents: 200_000, period: 'month' } as const
    expect(validBudgetTerms(terms, 'hourly')).toEqual(terms)
  })

  it.each([
    [{ capMinutes: 0 }],
    [{ capMinutes: -60 }],
    [{ capMinutes: 1.5 }],
    [{ capCents: 100 }], // both caps
    [{ period: 'year' as BudgetTerms['period'] }],
    [{ period: 'month' as const, resetDay: 29 }],
    [{ period: 'month' as const, resetDay: 0 }],
    [{ period: 'week' as const, resetDay: 0 }],
    [{ period: 'week' as const, resetDay: 8 }],
    [{ feeCents: 0 }],
  ])('rejects %o', (bad) => {
    expect(code(() => validBudgetTerms({ ...hours(10), ...bad }, 'hourly'))).toBe('invalid-budget')
  })

  describe('on a fixed-fee project', () => {
    const fee = (terms: Partial<BudgetTerms>): BudgetTerms => ({
      ...NO_BUDGET,
      feeCents: 200_000,
      ...terms,
    })

    it('needs a fee', () => {
      expect(code(() => validBudgetTerms(null, 'fixed'))).toBe('invalid-budget')
      expect(code(() => validBudgetTerms(hours(10), 'fixed'))).toBe('invalid-budget')
    })

    it('allows a one-off or monthly fee, with or without included hours', () => {
      expect(validBudgetTerms(fee({}), 'fixed')).toEqual(fee({}))
      const retainer = fee({ period: 'month', capMinutes: 1200, overage: 'hourly' })
      expect(validBudgetTerms(retainer, 'fixed')).toEqual(retainer)
    })

    it('refuses a money cap or a weekly fee', () => {
      expect(code(() => validBudgetTerms(fee({ capCents: 100 }), 'fixed'))).toBe('invalid-budget')
      expect(code(() => validBudgetTerms(fee({ period: 'week' }), 'fixed'))).toBe('invalid-budget')
    })

    it('drops overage unless it’s a monthly retainer with included hours', () => {
      expect(validBudgetTerms(fee({ overage: 'hourly' }), 'fixed').overage).toBe('none')
      expect(validBudgetTerms(fee({ period: 'month', overage: 'hourly' }), 'fixed').overage).toBe(
        'none',
      )
    })
  })
})

describe('assertBudgetHasRate', () => {
  const money = { ...NO_BUDGET, capCents: 100_000 }

  it('needs a project or client rate for a money cap', () => {
    const noRate = client({ hourlyRateCents: null })
    expect(code(() => assertBudgetHasRate(money, project(), noRate))).toBe('invalid-budget')
    expect(() =>
      assertBudgetHasRate(money, project({ hourlyRateCents: 5000 }), noRate),
    ).not.toThrow()
    expect(() => assertBudgetHasRate(money, project(), client())).not.toThrow()
  })

  it('allows an hours cap without a rate', () => {
    expect(() =>
      assertBudgetHasRate(hours(10), project(), client({ hourlyRateCents: null })),
    ).not.toThrow()
  })
})

describe('budgetAt', () => {
  const records = [
    budget({ id: 'a', startsAt: 0 }),
    budget({ id: 'c', startsAt: 300 }),
    budget({ id: 'b', startsAt: 100 }),
    budget({ id: 'gone', startsAt: 200, deletedAt: 5 }),
    budget({ id: 'other', projectId: 'p2', startsAt: 250 }),
  ]

  it('is the latest of the project’s records that has started', () => {
    expect(budgetAt(records, 'p1', 50)?.id).toBe('a')
    expect(budgetAt(records, 'p1', 250)?.id).toBe('b')
    expect(budgetAt(records, 'p1', 300)?.id).toBe('c')
  })

  it('is null before the first record and for a project without one', () => {
    expect(budgetAt([budget({ startsAt: 100 })], 'p1', 50)).toBeNull()
    expect(budgetAt(records, 'p3', 1000)).toBeNull()
  })
})

describe('budgetRange', () => {
  const now = at(2026, 3, 18, 15) // Wednesday 2026-03-18, 11:00 in New York
  const range = (terms: BudgetTerms, at = now) => budgetRange({ ...terms, startsAt: 500 }, at, NY)

  it('runs from the budget’s start for a budget over the whole stretch', () => {
    expect(range(hours(1))).toEqual({ start: 500, end: Infinity })
  })

  it('is the current local week for a weekly budget', () => {
    expect(range(hours(1, 'week'))).toEqual({
      start: at(2026, 3, 16, 4), // Monday midnight EDT
      end: at(2026, 3, 23, 4),
    })
  })

  it('starts a weekly budget on its reset weekday', () => {
    // Reset on Wednesday (3): the week runs Wednesday to Wednesday.
    expect(range(hours(1, 'week', 3))).toEqual({
      start: at(2026, 3, 18, 4),
      end: at(2026, 3, 25, 4),
    })
    // Reset on Sunday (7): the week began last Sunday.
    expect(range(hours(1, 'week', 7)).start).toBe(at(2026, 3, 15, 4))
  })

  it('starts on this month’s reset day once it has passed', () => {
    expect(range(hours(1, 'month', 15))).toEqual({
      start: at(2026, 3, 15, 4),
      end: at(2026, 4, 15, 4),
    })
  })

  it('starts on last month’s reset day before it comes round', () => {
    expect(range(hours(1, 'month', 20))).toEqual({
      start: at(2026, 2, 20, 5), // EST before the DST change
      end: at(2026, 3, 20, 4),
    })
  })

  it('resets exactly at local midnight on the reset day', () => {
    const midnight = at(2026, 3, 20, 4)
    expect(range(hours(1, 'month', 20), midnight).start).toBe(midnight)
  })
})

describe('budgetUsage', () => {
  const now = at(2026, 3, 18, 15)
  const base = { client: client(), now, zone: NY }
  const usage = (
    terms: BudgetTerms | null,
    sessions: Parameters<typeof budgetUsage>[0]['sessions'],
    p = project(),
    rest: Partial<Parameters<typeof budgetUsage>[0]> = {},
  ) =>
    budgetUsage({
      ...base,
      project: p,
      budgets: terms ? [budget(terms)] : [],
      sessions,
      ...rest,
    })

  it('is null without a budget, or with only a fee on an hourly project', () => {
    expect(usage(null, [])).toBeNull()
    expect(usage({ ...NO_BUDGET, feeCents: 1000 }, [])).toBeNull()
  })

  it('counts all of this project’s non-deleted time against an hours cap, including a running session', () => {
    const result = usage(hours(10), [
      session({ id: '1', startedAt: at(2026, 1, 5, 9), endedAt: at(2026, 1, 5, 11) }),
      session({ id: '2', startedAt: at(2026, 3, 18, 14), endedAt: null }), // running, 1h
      // Non-billable time counts too: an hours cap measures time spent.
      session({
        id: '3',
        billable: false,
        startedAt: at(2026, 3, 1, 9),
        endedAt: at(2026, 3, 1, 12),
      }),
      session({ id: '4', deletedAt: 1, startedAt: at(2026, 3, 2, 9), endedAt: at(2026, 3, 2, 12) }),
      session({
        id: '5',
        projectId: 'other',
        startedAt: at(2026, 3, 3, 9),
        endedAt: at(2026, 3, 3, 12),
      }),
    ])
    expect(result).toMatchObject({ used: 360, fraction: 0.6, spentMs: 6 * HOUR })
  })

  it('counts from the budget’s start', () => {
    const result = budgetUsage({
      ...base,
      project: project(),
      budgets: [budget({ ...hours(10), startsAt: at(2026, 2, 1) })],
      sessions: [
        session({ id: '1', startedAt: at(2026, 1, 5, 9), endedAt: at(2026, 1, 5, 11) }),
        session({ id: '2', startedAt: at(2026, 3, 5, 9), endedAt: at(2026, 3, 5, 10) }),
      ],
    })
    expect(result?.used).toBe(60)
  })

  it('includes billed sessions', () => {
    const result = usage(hours(2), [
      session({ billingBatchId: 'b1', startedAt: at(2026, 1, 5, 9), endedAt: at(2026, 1, 5, 12) }),
    ])
    expect(result?.fraction).toBe(1.5)
  })

  it('clips a rolling budget to the current period', () => {
    const result = usage(hours(4, 'week'), [
      // Sunday 23:00 to Monday 01:00 New York time: only the Monday hour counts.
      session({ id: '1', startedAt: at(2026, 3, 16, 3), endedAt: at(2026, 3, 16, 5) }),
      session({ id: '2', startedAt: at(2026, 3, 9, 12), endedAt: at(2026, 3, 9, 15) }), // last week
    ])
    expect(result).toMatchObject({ used: 60, fraction: 0.25 })
  })

  describe('money cap', () => {
    const money = { ...NO_BUDGET, capCents: 100_000 }

    it('measures at the billed rate for billed sessions and the effective rate otherwise', () => {
      const result = usage(
        money,
        [
          session({
            id: '1',
            billingBatchId: 'b1',
            billedRateCents: 12_000,
            startedAt: at(2026, 1, 5, 9),
            endedAt: at(2026, 1, 5, 11),
          }),
          session({ id: '2', startedAt: at(2026, 3, 2, 9), endedAt: at(2026, 3, 2, 9, 30) }),
        ],
        project({ hourlyRateCents: 15_000 }),
      )
      // 2h × $120 + 0.5h × $150 = $315
      expect(result).toMatchObject({ used: 31_500, fraction: 0.315 })
    })

    it('counts only billable time', () => {
      const result = usage(money, [session({ billable: false })])
      expect(result).toMatchObject({ used: 0, spentMs: 0 })
    })

    it('counts nothing for time billed with no rate', () => {
      const result = usage(
        money,
        [session({ billingBatchId: 'b1', billedRateCents: null })],
        project({ hourlyRateCents: 15_000 }),
      )
      expect(result).toMatchObject({ used: 0, fraction: 0 })
    })

    it('has no usage once the rate is gone', () => {
      const result = usage(money, [session()], project(), {
        client: client({ hourlyRateCents: null }),
      })
      expect(result).toMatchObject({ used: null, fraction: null })
    })
  })

  describe('fixed fee', () => {
    const fixed = project({ billingType: 'fixed', hourlyRateCents: 10_000 })
    const retainer: BudgetTerms = {
      ...NO_BUDGET,
      feeCents: 200_000,
      period: 'month',
      capMinutes: 10 * 60,
      overage: 'hourly',
    }
    // 12h this month (March, from the 1st in New York), and 3h last month.
    const sessions = [
      session({ id: '1', startedAt: at(2026, 2, 20, 14), endedAt: at(2026, 2, 20, 17) }),
      session({ id: '2', startedAt: at(2026, 3, 2, 14), endedAt: at(2026, 3, 2, 22) }),
      session({
        id: '3',
        billable: false,
        startedAt: at(2026, 3, 10, 14),
        endedAt: at(2026, 3, 10, 18),
      }),
    ]

    it('measures a retainer’s month, with time past the cap as overage at the hourly rate', () => {
      const result = usage(retainer, sessions, fixed)
      expect(result).toMatchObject({
        spentMs: 12 * HOUR,
        used: 720,
        fraction: 1.2,
        overage: { ms: 2 * HOUR, cents: 20_000 },
      })
      // ($2,000 + $200) / 12h
      expect(result?.effectiveRateCents).toBe(18_333)
    })

    it('values overage at its exact time (rounding is for Billing)', () => {
      const result = usage(
        retainer,
        [session({ startedAt: at(2026, 3, 2, 14), endedAt: at(2026, 3, 3, 0, 7) })], // 10:07
        fixed,
      )
      expect(result?.overage).toEqual({ ms: 7 * 60_000, cents: 1167 })
    })

    it('shows overage time but no amount without a rate', () => {
      const result = usage(retainer, sessions, project({ billingType: 'fixed' }), {
        client: client({ hourlyRateCents: null }),
      })
      expect(result?.overage).toEqual({ ms: 2 * HOUR, cents: null })
      expect(result?.effectiveRateCents).toBe(16_667) // $2,000 / 12h
    })

    it('has no overage when the retainer doesn’t charge for it', () => {
      const result = usage({ ...retainer, overage: 'none' }, sessions, fixed)
      expect(result?.overage).toBeNull()
      expect(result?.fraction).toBe(1.2)
    })

    it('tracks a one-off fee with no cap: time spent and the effective rate', () => {
      const result = usage({ ...NO_BUDGET, feeCents: 300_000 }, sessions, fixed)
      expect(result).toMatchObject({ cap: null, used: null, fraction: null, spentMs: 15 * HOUR })
      expect(result?.effectiveRateCents).toBe(20_000) // $3,000 / 15h
    })

    it('has no effective rate until time is tracked', () => {
      expect(usage(retainer, [], fixed)?.effectiveRateCents).toBeNull()
    })

    it('ignores a money cap left from when the project was hourly', () => {
      const result = usage({ ...NO_BUDGET, feeCents: 1000, capCents: 5000 }, sessions, fixed)
      expect(result?.cap).toBeNull()
    })
  })
})

describe('budgetHistory', () => {
  // UTC keeps the period boundaries easy to read.
  const zone = 'UTC'
  const work = (id: string, y: number, mo: number, d: number, h: number) =>
    session({ id, startedAt: at(y, mo, d, 9), endedAt: at(y, mo, d, 9) + h * HOUR })

  it('lists each period of a rolling budget from the first session, newest first', () => {
    const history = budgetHistory({
      project: project(),
      client: client(),
      budgets: [budget({ ...hours(20, 'month'), startsAt: 0 })],
      sessions: [work('a', 2026, 9, 3, 25), work('b', 2026, 10, 7, 12)],
      now: at(2026, 11, 20),
      zone,
    })
    expect(
      history.rows.map((r) => [
        new Date(r.range.start).toISOString().slice(0, 10),
        r.spentMs / HOUR,
        r.inProgress,
      ]),
    ).toEqual([
      ['2026-11-01', 0, true],
      ['2026-10-01', 12, false],
      ['2026-09-01', 25, false],
    ])
    expect(history.recent).toEqual({
      count: 2,
      period: 'month',
      unit: 'minutes',
      averageUsed: 18.5 * 60,
      cap: 1200,
      overCount: 1,
    })
  })

  it('measures each period against the terms it had, and a shortened period after a reset-day change', () => {
    const budgets = [
      budget({ id: 'b1', ...hours(20, 'month'), startsAt: 0 }),
      budget({ id: 'b2', ...hours(30, 'month', 15), startsAt: at(2026, 10, 15) }),
    ]
    const { rows, recent } = budgetHistory({
      project: project(),
      client: client(),
      budgets,
      sessions: [work('a', 2026, 9, 3, 1)],
      now: at(2026, 11, 20),
      zone,
    })
    expect(rows.map((r) => [r.range.start, r.range.end, r.cap?.amount])).toEqual([
      [at(2026, 11, 15), at(2026, 12, 15), 1800],
      [at(2026, 10, 15), at(2026, 11, 15), 1800],
      // October under the old terms ends early, where the new reset day starts.
      [at(2026, 10, 1), at(2026, 10, 15), 1200],
      [at(2026, 9, 1), at(2026, 10, 1), 1200],
    ])
    expect(recent?.cap).toBeNull()
  })

  it('gives each total budget (each restart) one row', () => {
    const { rows, recent } = budgetHistory({
      project: project(),
      client: client(),
      budgets: [
        budget({ id: 'b1', ...hours(10), startsAt: 0 }),
        budget({ id: 'b2', ...hours(8), startsAt: at(2026, 9, 10) }),
      ],
      sessions: [work('a', 2026, 9, 3, 6), work('b', 2026, 9, 15, 3)],
      now: at(2026, 9, 20),
      zone,
    })
    expect(rows.map((r) => [r.spentMs / HOUR, r.cap?.amount, r.inProgress])).toEqual([
      [3, 480, true],
      [6, 600, false],
    ])
    expect(recent).toBeNull()
  })

  it('leaves out a one-off budget that ended before the first session', () => {
    const { rows } = budgetHistory({
      project: project(),
      client: client(),
      budgets: [
        budget({ id: 'b1', ...hours(10), startsAt: 0 }),
        budget({ id: 'b2', ...hours(10), startsAt: at(2026, 9, 10) }),
      ],
      sessions: [work('a', 2026, 9, 15, 2)],
      now: at(2026, 9, 20),
      zone,
    })
    expect(rows.map((r) => [r.range.start, r.spentMs / HOUR])).toEqual([[at(2026, 9, 10), 2]])
  })

  it('leaves out stretches with no budget', () => {
    const { rows } = budgetHistory({
      project: project(),
      client: client(),
      budgets: [
        budget({ id: 'b1', ...hours(10), startsAt: 0 }),
        budget({ id: 'b2', ...NO_BUDGET, startsAt: at(2026, 9, 10) }),
      ],
      sessions: [work('a', 2026, 9, 3, 6)],
      now: at(2026, 9, 20),
      zone,
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]!.inProgress).toBe(false)
  })

  it('agrees with the overage Totals and the log count, across a change of included hours', () => {
    const retainer = (id: string, h: number, startsAt: number) =>
      budget({ id, ...hours(h, 'month'), feeCents: 200_000, overage: 'hourly', startsAt })
    const budgets = [retainer('b1', 10, 0), retainer('b2', 5, at(2026, 10, 1))]
    const p = project({ billingType: 'fixed' })
    const sessions = [
      work('a', 2026, 9, 3, 12),
      work('b', 2026, 10, 7, 4),
      work('c', 2026, 10, 8, 3),
    ]
    const now = at(2026, 10, 20)
    const { rows } = budgetHistory({ project: p, client: client(), budgets, sessions, now, zone })
    expect(rows.map((r) => r.overage?.ms)).toEqual([2 * HOUR, 2 * HOUR])
    const billing = hourlyBilling({ projects: [p], budgets, sessions, now, zone })
    const logged = sessions.reduce((n, s) => n + hourlyDuration(s, billing, ALL_TIME_RANGE, now), 0)
    expect(logged).toBe(rows.reduce((n, r) => n + r.overage!.ms, 0))
    // Effective rate: ($2,000 + 2h × $100) ÷ 7h.
    expect(rows[0]!.effectiveRateCents).toBe(Math.round(220_000 / 7))
  })
})

describe('parseHours / toHoursInput', () => {
  it.each([
    ['20', 1200],
    ['12.5', 750],
    ['12,5', 750],
    ['1:30', 90],
    [' 8 ', 480],
    ['', null],
  ])('parses %j', (text, minutes) => {
    expect(parseHours(text)).toBe(minutes)
  })

  it.each(['abc', '1.2.3', '-4', '1:75'])('rejects %j', (text) => {
    expect(code(() => parseHours(text))).toBe('invalid-budget')
  })

  it('formats minutes as hours', () => {
    expect(toHoursInput(1200)).toBe('20')
    expect(toHoursInput(750)).toBe('12.5')
    expect(toHoursInput(100)).toBe('1.67')
  })
})

describe('ISO weekdays', () => {
  it('converts to and from date-fns weekdays (0 = Sunday)', () => {
    expect(isoToWeekStartDay(1)).toBe(1)
    expect(isoToWeekStartDay(7)).toBe(0)
    expect(weekStartDayToIso(0)).toBe(7)
    expect(weekStartDayToIso(6)).toBe(6)
  })
})

describe('earlierTime and timeInCurrentBudget', () => {
  const oct3 = at(2026, 10, 3)
  const dec17 = at(2026, 12, 17)
  const now = at(2026, 12, 18)
  const hours = budget({ id: 'hours', startsAt: oct3, capMinutes: 600 })
  const fee = budget({ id: 'fee', startsAt: dec17, feeCents: 300_000, capMinutes: 600 })
  const sessions = [
    // Before any budget, inside the earlier one, across the switch, and after it.
    session({ id: 'a', startedAt: at(2026, 9, 1, 9), endedAt: at(2026, 9, 1, 11) }),
    session({ id: 'b', startedAt: at(2026, 10, 5, 9), endedAt: at(2026, 10, 5, 12) }),
    session({ id: 'c', startedAt: at(2026, 12, 16, 23), endedAt: at(2026, 12, 17, 1) }),
    session({ id: 'd', startedAt: at(2026, 12, 17, 9), endedAt: at(2026, 12, 17, 10) }),
  ]

  it('counts the time in the earlier one-off budget, and when it starts', () => {
    expect(earlierTime([hours, fee], sessions, 'fixed', now)).toEqual({
      ms: 4 * HOUR,
      since: at(2026, 10, 5, 9),
      removesBudget: true,
    })
  })

  it('counts all earlier time when nothing came before, and nothing when there is none', () => {
    expect(earlierTime([fee], sessions, 'fixed', now)).toMatchObject({
      ms: 6 * HOUR,
      since: at(2026, 9, 1, 9),
      removesBudget: false,
    })
    expect(earlierTime([fee], sessions.slice(3), 'fixed', now)).toBeNull()
  })

  it('measures the current budget so far, or all time without one', () => {
    expect(timeInCurrentBudget([hours, fee], sessions, now)).toBe(2 * HOUR)
    expect(timeInCurrentBudget([], sessions, now)).toBe(8 * HOUR)
  })
})
