// SPDX-License-Identifier: GPL-3.0-or-later
// Overage in Billing (SPEC.md §6): finished retainer months billed through batches.
import { describe, expect, it } from 'vitest'
import { billingLines, createBatch, unbilledByClient, unlockSession } from '../src/billing'
import { NO_BUDGET, planBudgetEdit } from '../src/budget'
import type { SessionChange } from '../src/changes'
import {
  billedOverageEnd,
  hourlyBilling,
  hourlyDuration,
  overageSplit,
  unbilledOverageMonths,
  type HourlyBilling,
} from '../src/overage'
import { ALL_TIME_RANGE } from '../src/ranges'
import type { Session } from '../src/types'
import { HOUR, at, budget, client, ctx, project, session } from './fixtures'

/** The sessions after core's changes (updates only, here). */
function applySessionChanges(list: readonly Session[], changes: SessionChange[]): Session[] {
  const patches = new Map(changes.flatMap((c) => (c.kind === 'update' ? [[c.id, c.patch]] : [])))
  return list.map((s) => ({ ...s, ...patches.get(s.id) }))
}

const zone = 'UTC'
const acme = client() // $100/hr
const retainer = project({ billingType: 'fixed' })
const projects = [retainer]
// $2,000 a month for 10 included hours, overage billed hourly.
const budgets = [
  budget({
    ...NO_BUDGET,
    capMinutes: 600,
    period: 'month',
    feeCents: 200_000,
    overage: 'hourly',
  }),
]
const work = (id: string, mo: number, d: number, h: number, more: Partial<Session> = {}) =>
  session({ id, startedAt: at(2026, mo, d, 9), endedAt: at(2026, mo, d, 9) + h * HOUR, ...more })

// October: 12h, so 2h over. November: 3h, under. December (current): 12h.
const sessions = [
  work('a', 10, 5, 6),
  work('b', 10, 12, 6),
  work('c', 11, 3, 3),
  work('d', 12, 2, 12),
]
const now = at(2026, 12, 10)
const billingOf = (list: readonly Session[]): HourlyBilling =>
  hourlyBilling({ projects, budgets, sessions: list, now, zone })
const monthsOf = (list: readonly Session[]) =>
  unbilledOverageMonths({
    projects,
    budgets,
    sessions: list,
    now,
    zone,
    billing: billingOf(list),
  })

describe('unbilledOverageMonths', () => {
  it('offers finished months with overage, not the current one or months under', () => {
    expect(monthsOf(sessions)).toEqual([
      {
        key: `p1:${at(2026, 10, 1)}`,
        projectId: 'p1',
        range: { start: at(2026, 10, 1), end: at(2026, 11, 1) },
        ms: 2 * HOUR,
        sessionIds: ['a', 'b'],
        trackedMs: 12 * HOUR,
      },
    ])
  })

  it('waits while a timer is running in the month', () => {
    const running = work('r', 10, 31, 0, { startedAt: at(2026, 10, 31, 23), endedAt: null })
    expect(monthsOf([...sessions, running])).toEqual([])
  })
})

/** Bills October's overage, returning the sessions as saved and the batch's lines. */
function billOctober(list: readonly Session[] = sessions) {
  const months = monthsOf(list)
  const result = createBatch(
    {
      clientId: 'c1',
      range: { start: 0, end: now },
      sessionIds: [],
      overageMonths: [months[0]!.key],
      reference: 'INV-7',
      billedAt: now,
      note: '',
      timeZone: zone,
    },
    {
      sessions: list,
      projects,
      client: acme,
      overageMonths: months,
      rounding: { minutes: 15, mode: 'up', scope: 'session' },
    },
    ctx(now),
  )
  const saved = applySessionChanges(list, result.sessions)
  return { saved, batch: result.batch }
}

describe('billing a month’s overage', () => {
  it('locks every session of the month as overage, at the current rate', () => {
    const { saved } = billOctober()
    const byId = new Map(saved.map((s) => [s.id, s]))
    for (const id of ['a', 'b']) {
      expect(byId.get(id)).toMatchObject({
        billingBatchId: 'new-1',
        billedOverage: true,
        billedRateCents: 10_000,
      })
    }
    expect(byId.get('c')!.billingBatchId).toBeNull()
    expect(monthsOf(saved)).toEqual([])
  })

  it('bills one line for the month: its overage only, rounded once as a total', () => {
    const { saved } = billOctober([...sessions, work('e', 10, 20, 0.1)])
    const inBatch = saved.filter((s) => s.billingBatchId === 'new-1')
    const lines = billingLines(
      inBatch,
      projects,
      acme,
      { minutes: 15, mode: 'up', scope: 'session' },
      now,
      zone,
      billingOf(saved),
    )
    // 2h 6m over, rounded up once to 2h 15m (not per session).
    expect(lines).toEqual([
      {
        projectId: 'p1',
        overageMonth: at(2026, 10, 1),
        rateCents: 10_000,
        count: 3,
        ms: 2.1 * HOUR,
        billedMs: 2.25 * HOUR,
        amountCents: 22_500,
      },
    ])
  })

  it('counts unbilled overage in the client’s unbilled total', () => {
    const [unbilled] = unbilledByClient(
      sessions,
      projects,
      [acme],
      { minutes: 0, mode: 'up', scope: 'project' },
      now,
      zone,
      billingOf(sessions),
      monthsOf(sessions),
    )
    expect(unbilled).toMatchObject({ clientId: 'c1', billedMs: 2 * HOUR, count: 2 })
    expect(unbilled!.amount).toEqual({ currency: 'USD', cents: 20_000 })
  })

  it('refuses a month whose sessions aren’t all there to lock', () => {
    const months = monthsOf(sessions)
    expect(() =>
      createBatch(
        {
          clientId: 'c1',
          range: { start: 0, end: now },
          sessionIds: [],
          overageMonths: [months[0]!.key],
          reference: '',
          billedAt: now,
          note: '',
          timeZone: zone,
        },
        {
          sessions: sessions.filter((s) => s.id !== 'b'),
          projects,
          client: acme,
          overageMonths: months,
          rounding: { minutes: 0, mode: 'up', scope: 'project' },
        },
        ctx(now),
      ),
    ).toThrow(/can no longer be billed/)
  })

  it('keeps what was billed when time is added to the month later', () => {
    const { saved } = billOctober()
    // A forgotten morning, before the billed sessions, added after billing.
    const late = [...saved, work('early', 10, 1, 1)]
    const billing = billingOf(late)
    const billedMs = late
      .filter((s) => s.billedOverage)
      .reduce((n, s) => n + hourlyDuration(s, billing, ALL_TIME_RANGE, now), 0)
    expect(billedMs).toBe(2 * HOUR)
    // The new hour is past the included hours: October offers it as new overage.
    expect(monthsOf(late)).toMatchObject([{ ms: HOUR, sessionIds: ['early'] }])
  })

  it('still counts billed overage if the project goes back to hourly', () => {
    const { saved } = billOctober()
    const hourly = hourlyBilling({
      projects: [{ ...retainer, billingType: 'hourly' }],
      budgets,
      sessions: saved,
      now,
      zone,
    })
    const b = saved.find((s) => s.id === 'b')!
    expect(hourlyDuration(b, hourly, ALL_TIME_RANGE, now)).toBe(2 * HOUR)
  })
})

describe('unlocking billed overage', () => {
  it('unlocks the whole month together', () => {
    const { saved } = billOctober()
    const a = saved.find((s) => s.id === 'a')!
    const inBatch = saved.filter((s) => s.billingBatchId === 'new-1')
    const changes = unlockSession(a, inBatch, billingOf(saved), ctx(now))
    expect(changes.map((c) => (c.kind === 'update' ? c.id : '')).sort()).toEqual(['a', 'b'])
    expect(changes[0]).toMatchObject({
      patch: { billingBatchId: null, billedRateCents: null, billedOverage: false },
    })
  })

  it('unlocks only the session itself when it was billed by the hour', () => {
    const hourlyOne = work('h', 10, 5, 1, { billingBatchId: 'B', billedRateCents: 10_000 })
    expect(unlockSession(hourlyOne, [hourlyOne], billingOf([hourlyOne]), ctx(now))).toHaveLength(1)
  })
})

describe('budget edits after billing', () => {
  it('never start a record inside a billed month', () => {
    const { saved } = billOctober()
    const billedUntil = billedOverageEnd(budgets, saved, zone)
    expect(billedUntil).toBe(at(2026, 11, 1))
    // A reset day of the 20th would start the new record on 20 October.
    const plan = planBudgetEdit({
      current: budgets[0]!,
      next: { ...budgets[0]!, resetDay: 20 },
      billingType: 'fixed',
      billingTypeChanged: false,
      billedUntil,
      now: at(2026, 11, 5),
      zone,
    })
    expect(plan).toEqual({ kind: 'insert', startsAt: at(2026, 11, 1) })
  })
})

describe('overageSplit (Budget History)', () => {
  const october = { start: at(2026, 10, 1), end: at(2026, 11, 1) }
  const split = (list: readonly Session[], overageMs: number) =>
    overageSplit({ sessions: list, range: october, capMinutes: 600, overageMs, now })

  it('is all unbilled before billing, all billed after', () => {
    expect(split(sessions, 2 * HOUR)).toEqual({ billedMs: 0, unbilledMs: 2 * HOUR })
    expect(split(billOctober().saved, 2 * HOUR)).toEqual({ billedMs: 2 * HOUR, unbilledMs: 0 })
  })

  it('counts time added after billing as unbilled', () => {
    const late = [...billOctober().saved, work('early', 10, 1, 1)]
    expect(split(late, 3 * HOUR)).toEqual({ billedMs: 2 * HOUR, unbilledMs: HOUR })
  })
})
