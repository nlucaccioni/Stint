// SPDX-License-Identifier: GPL-3.0-or-later
// Overage in Billing (SPEC.md §6): finished retainer months billed through batches.
import { describe, expect, it } from 'vitest'
import {
  addToBatch,
  billingLines,
  billingSummary,
  createBatch,
  monthSessions,
  unbillBatch,
  unbilledByClient,
  unlockSession,
} from '../src/billing'
import { NO_BUDGET, planBudgetEdit } from '../src/budget'
import type { SessionChange } from '../src/changes'
import {
  billedOverageEnd,
  hourlyBilling,
  hourlyDuration,
  onlyMonths,
  overageSplit,
  unbilledOverageMonths,
  type HourlyBilling,
} from '../src/overage'
import { ALL_TIME_RANGE } from '../src/ranges'
import type { Session } from '../src/types'
import { HOUR, at, budget, client, ctx, project, session } from './fixtures'

/** The sessions after core's changes. */
function applySessionChanges(list: readonly Session[], changes: SessionChange[]): Session[] {
  const patches = new Map<string, Partial<Session>>()
  for (const c of changes) {
    if (c.kind === 'update') patches.set(c.id, { ...patches.get(c.id), ...c.patch })
  }
  const added = changes.flatMap((c) => (c.kind === 'insert' ? [c.session] : []))
  return [...list.map((s) => ({ ...s, ...patches.get(s.id) })), ...added]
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
  unbilledOverageMonths({ sessions: list, now, billing: billingOf(list) })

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

/** Bills October's overage, returning the sessions as saved and the batch. */
function billOctober(list: readonly Session[] = sessions, batchId = 'new-1') {
  const months = monthsOf(list).filter((m) => m.range.start === at(2026, 10, 1))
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
    { ...ctx(now), newId: () => batchId },
  )
  const saved = applySessionChanges(list, result.sessions)
  return { saved, batch: result.batch }
}

/** A batch's billed overage, by batch id. */
function overageByBatch(list: readonly Session[]): Record<string, number> {
  const billing = billingOf(list)
  const result: Record<string, number> = {}
  for (const s of list.filter((x) => x.billedOverage)) {
    result[s.billingBatchId!] =
      (result[s.billingBatchId!] ?? 0) + hourlyDuration(s, billing, ALL_TIME_RANGE, now)
  }
  return result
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

describe('a month billed in two batches', () => {
  // October billed, then a forgotten hour added and billed in a later batch.
  const twice = () => {
    const first = billOctober()
    const second = billOctober([...first.saved, work('early', 10, 1, 1)], 'new-2')
    return { first: first.batch, second: second.batch, saved: second.saved }
  }

  it('keeps each batch’s figure: the earlier batch counts first', () => {
    expect(overageByBatch(twice().saved)).toEqual({ 'new-1': 2 * HOUR, 'new-2': HOUR })
  })

  it('refuses to release the earlier batch’s overage while the later one bills it', () => {
    const { first, saved } = twice()
    const a = saved.find((s) => s.id === 'a')!
    expect(() => unlockSession(a, saved, billingOf(saved), ctx(now))).toThrow(/later batch/)
    expect(() =>
      unbillBatch(first, saved, ctx(now), { sessions: saved, hourly: billingOf(saved) }),
    ).toThrow(/later batch/)
  })

  it('releases the later batch’s overage, leaving the earlier figure as it was', () => {
    const { second, saved } = twice()
    const result = unbillBatch(second, saved, ctx(now), {
      sessions: saved,
      hourly: billingOf(saved),
    })
    expect(overageByBatch(applySessionChanges(saved, result.sessions))).toEqual({
      'new-1': 2 * HOUR,
    })
  })

  it('refuses to add the month to an earlier batch than one that bills it', () => {
    const { first, saved } = twice()
    const more = [...saved, work('more', 10, 2, 1)]
    const months = monthsOf(more)
    expect(() =>
      addToBatch(
        first,
        { sessionIds: [], overageMonths: [months[0]!.key] },
        { sessions: more, projects, client: acme, overageMonths: months },
        ctx(now),
      ),
    ).toThrow(/later batch/)
  })
})

describe('a session crossing into another month', () => {
  // 31 Oct 10pm to 1 Nov noon: 2h in October, 12h in November (5h over there).
  const crossing = session({
    id: 'x',
    startedAt: at(2026, 10, 31, 22),
    endedAt: at(2026, 11, 1, 12),
  })
  const list = [...sessions, crossing]
  const october = () => monthsOf(list).filter((m) => m.range.start === at(2026, 10, 1))

  it('counts only the chosen month’s piece before billing', () => {
    const months = october()
    const summary = billingSummary(
      monthSessions(months, list),
      projects,
      acme,
      { minutes: 0, mode: 'up', scope: 'project' },
      now,
      zone,
      onlyMonths(billingOf(list), months),
    )
    expect(summary).toMatchObject({ count: 3, billedMs: 4 * HOUR })
  })

  it('is split at the month’s end when billed, so the next month stays unbilled', () => {
    const { saved } = billOctober(list)
    expect(saved.find((s) => s.id === 'x')).toMatchObject({
      startedAt: at(2026, 10, 31, 22),
      endedAt: at(2026, 11, 1),
      billedOverage: true,
    })
    const rest = saved.find((s) => s.startedAt === at(2026, 11, 1))!
    expect(rest).toMatchObject({ endedAt: at(2026, 11, 1, 12), billingBatchId: null })
    expect(overageByBatch(saved)).toEqual({ 'new-1': 4 * HOUR })
    // November is still offered, whole.
    expect(monthsOf(saved)).toMatchObject([
      { range: { start: at(2026, 11, 1) }, ms: 5 * HOUR, sessionIds: ['c', rest.id] },
    ])
    expect(billedOverageEnd(budgets, saved, zone)).toBe(at(2026, 11, 1))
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
