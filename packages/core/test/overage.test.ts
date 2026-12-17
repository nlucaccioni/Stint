// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import { batchCandidates } from '../src/billing'
import { filterSessions } from '../src/filters'
import { ALL_HOURLY, hourlyBilling, hourlyDuration, isBilledHourly } from '../src/overage'
import { computeTotals, dailyTotals } from '../src/totals'
import type { Session } from '../src/types'
import { HOUR, at, budget, client, project, session } from './fixtures'

const NY = 'America/New_York'
const now = at(2026, 3, 20, 20)
// A $2,000 retainer with 10 included hours a month, overage billed at $100/h.
const retainer = budget({
  feeCents: 200_000,
  period: 'month',
  capMinutes: 10 * 60,
  overage: 'hourly',
})
const projects = [
  project({ id: 'p1', billingType: 'fixed', hourlyRateCents: 10_000 }),
  project({ id: 'h1', name: 'Hourly' }),
]

/** A session on p1 from `start` for `hours` hours (times are UTC). */
function work(id: string, start: number, hours: number, overrides: Partial<Session> = {}) {
  return session({ id, startedAt: start, endedAt: start + hours * HOUR, ...overrides })
}

function billing(sessions: Session[], budgets = [retainer]) {
  return hourlyBilling({ projects, budgets, sessions, now, zone: NY })
}

describe('hourlyBilling', () => {
  it('fills the included hours in the order worked; the rest of the month is overage', () => {
    const sessions = [
      work('b', at(2026, 3, 5, 14), 4),
      work('a', at(2026, 3, 2, 14), 8), // worked first, though listed second
      work('c', at(2026, 3, 9, 14), 2),
    ]
    const { overage } = billing(sessions)
    expect(overage.has('a')).toBe(false)
    // b crosses the cap after 2 of its 4 hours.
    expect(overage.get('b')).toEqual([{ start: at(2026, 3, 5, 16), end: at(2026, 3, 5, 18) }])
    expect(overage.get('c')).toEqual([{ start: at(2026, 3, 9, 14), end: at(2026, 3, 9, 16) }])
  })

  it('starts again each month, splitting a session that crosses the reset', () => {
    const sessions = [
      work('feb', at(2026, 2, 10, 14), 10), // February's cap, used up exactly
      // 10pm Feb 28 to 2am Mar 1 New York time: two February hours over, two March hours not.
      work('cross', at(2026, 3, 1, 3), 4),
    ]
    const { overage } = billing(sessions)
    expect(overage.get('cross')).toEqual([{ start: at(2026, 3, 1, 3), end: at(2026, 3, 1, 5) }])
  })

  it('counts a running session up to now', () => {
    const { overage } = billing([
      work('a', at(2026, 3, 2, 14), 9),
      session({ id: 'run', startedAt: at(2026, 3, 20, 17), endedAt: null }),
    ])
    expect(overage.get('run')).toEqual([{ start: at(2026, 3, 20, 18), end: now }])
  })

  it('counts non-billable sessions, skips deleted ones and other projects', () => {
    const { overage } = billing([
      work('a', at(2026, 3, 2, 14), 8, { billable: false }),
      work('gone', at(2026, 3, 3, 14), 8, { deletedAt: 1 }),
      work('h', at(2026, 3, 3, 14), 8, { projectId: 'h1' }),
      work('b', at(2026, 3, 4, 14), 3),
    ])
    expect([...overage.keys()]).toEqual(['b'])
    expect(overage.get('b')).toEqual([{ start: at(2026, 3, 4, 16), end: at(2026, 3, 4, 17) }])
  })

  it('has no overage unless the retainer charges for it', () => {
    const sessions = [work('a', at(2026, 3, 2, 14), 12)]
    expect(billing(sessions, [budget({ ...retainer, overage: 'none' })]).overage.size).toBe(0)
    expect(billing(sessions, []).overage.size).toBe(0)
  })

  it('uses the terms in effect at the time', () => {
    const records = [
      budget({ ...retainer, id: 'old', overage: 'none' }),
      budget({ ...retainer, id: 'new', startsAt: at(2026, 3, 1, 5) }), // from March
    ]
    const sessions = [work('feb', at(2026, 2, 10, 14), 12), work('mar', at(2026, 3, 10, 14), 12)]
    const { overage } = billing(sessions, records)
    expect(overage.has('feb')).toBe(false)
    expect(overage.get('mar')).toEqual([{ start: at(2026, 3, 11, 0), end: at(2026, 3, 11, 2) }])
  })
})

describe('hourlyDuration', () => {
  const sessions = [
    work('a', at(2026, 3, 2, 14), 12),
    work('h', at(2026, 3, 2, 14), 3, { projectId: 'h1' }),
  ]
  const b = billing(sessions)

  it('is only the overage on a fixed-fee project, clipped to the range', () => {
    const all = { start: 0, end: Infinity }
    expect(hourlyDuration(sessions[0]!, b, all, now)).toBe(2 * HOUR)
    // The overage is the session's last two hours; this range keeps one of them.
    expect(hourlyDuration(sessions[0]!, b, { start: 0, end: at(2026, 3, 3, 1) }, now)).toBe(HOUR)
  })

  it('is the whole billable session on an hourly project', () => {
    expect(hourlyDuration(sessions[1]!, b, { start: 0, end: Infinity }, now)).toBe(3 * HOUR)
    const nonBillable = { ...sessions[1]!, billable: false }
    expect(hourlyDuration(nonBillable, b, { start: 0, end: Infinity }, now)).toBe(0)
    expect(isBilledHourly(nonBillable, b)).toBe(false)
  })

  it('keeps time billed before the project became fixed-fee', () => {
    const billed = work('old', at(2026, 2, 2, 14), 3, {
      billingBatchId: 'b1',
      billedRateCents: 9_000,
    })
    const later = billing([billed])
    expect(hourlyDuration(billed, later, { start: 0, end: Infinity }, now)).toBe(3 * HOUR)
    expect(isBilledHourly(billed, later)).toBe(true)
  })
})

describe('filters and totals with fixed-fee projects', () => {
  const sessions = [
    work('within', at(2026, 3, 2, 14), 8),
    work('over', at(2026, 3, 3, 14), 4), // 2h within the cap, 2h over
    work('hb', at(2026, 3, 3, 14), 1, { projectId: 'h1' }),
    work('hn', at(2026, 3, 3, 16), 1, { projectId: 'h1', billable: false }),
  ]
  const b = billing(sessions)
  const ids = (filter: Parameters<typeof filterSessions>[1]['billing']) =>
    filterSessions(
      sessions,
      { scope: { kind: 'all' }, billing: filter },
      projects,
      new Map(),
      b,
    ).map((s) => s.id)

  it('Billable means billed by the hour: hourly billable time and sessions with overage', () => {
    expect(ids('billable')).toEqual(['over', 'hb'])
    expect(ids('nonBillable')).toEqual(['hn'])
    expect(ids('fixedFee')).toEqual(['within', 'over'])
    // Unbilled overage counts as unbilled (SPEC.md §6 "Overage in Billing").
    expect(ids('unbilled')).toEqual(['over', 'hb', 'hn'])
  })

  it('treats every session as hourly without fixed-fee information', () => {
    expect(
      filterSessions(
        sessions,
        { scope: { kind: 'all' }, billing: 'billable' },
        projects,
        new Map(),
        ALL_HOURLY,
      ),
    ).toHaveLength(3)
  })

  const range = { start: at(2026, 3, 1), end: at(2026, 4, 1) }
  const input = { sessions, projects, clients: [client()], range, now, hourly: b }

  it('adds only overage to billable time and amounts', () => {
    const totals = computeTotals(input)
    expect(totals.ms).toBe(14 * HOUR)
    expect(totals.billableMs).toBe(3 * HOUR) // 1h hourly + 2h overage
    expect(totals.amounts).toEqual([{ currency: 'USD', cents: 30_000 }])
  })

  it('counts only time billed by the hour for the Billable filter', () => {
    const billable = filterSessions(
      sessions,
      { scope: { kind: 'all' }, billing: 'billable' },
      projects,
      new Map(),
      b,
    )
    expect(computeTotals({ ...input, sessions: billable, billableOnly: true }).ms).toBe(3 * HOUR)
    const days = dailyTotals(
      billable,
      { start: at(2026, 3, 3, 5), end: at(2026, 3, 4, 5) },
      NY,
      now,
      b,
      true,
    )
    expect(days[0]!.ms).toBe(3 * HOUR)
  })

  it('leaves fixed-fee projects out of billing', () => {
    const candidates = batchCandidates(sessions, projects, 'c1', { start: 0, end: Infinity })
    expect(candidates.map((s) => s.id)).toEqual(['hb'])
  })
})
