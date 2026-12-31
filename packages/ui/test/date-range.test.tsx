// SPDX-License-Identifier: GPL-3.0-or-later
// The date ranges on the Time and Totals tabs: what each chip, arrow and custom
// date selects. The tabs look alike but differ in two ways: Time has arrows, and
// its Custom starts from the range being shown, where Totals' starts at today.
import { act, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  resolveRange,
  resolveTimeSelection,
  toLocalParts,
  type RangeSelection,
  type SessionFilter,
  type TimeSelection,
} from '@stint/core'
import { SessionLog } from '../src/log/SessionLog'
import { TotalsView } from '../src/totals/TotalsView'
import { all, button, click, render } from './render'

const zone = 'America/New_York'
// Tuesday, March 10, 2026, 11:30 PM in New York (already Wednesday in UTC).
const NOW = Date.UTC(2026, 2, 11, 3, 30)
const TODAY = '2026-03-10'
const SUNDAY = 0
const filter: SessionFilter = { scope: { kind: 'all' }, billing: 'all' }
const none = { filter, onFilterChange: () => {}, sessions: [], projects: [], clients: [], zone }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
})
afterEach(() => {
  vi.useRealTimers()
})

/** What's selected now, and the local dates it covers. */
let selected: TimeSelection | RangeSelection
let dates: string

const covers = (range: { start: number; end: number }) =>
  `${toLocalParts(range.start, zone).date} to ${toLocalParts(range.end - 1, zone).date}`

/** The Time tab, keeping its selection as the app does. */
function Time({ initial }: { initial: TimeSelection }) {
  const [selection, setSelection] = useState(initial)
  const range = resolveTimeSelection(selection, NOW, zone, SUNDAY)
  return (
    <SessionLog
      {...none}
      selection={selection}
      onSelectionChange={(next) => {
        selected = next
        dates = covers(resolveTimeSelection(next, NOW, zone, SUNDAY))
        setSelection(next)
      }}
      range={range}
      batches={[]}
      onAdd={() => {}}
      onEdit={() => {}}
      onUpdateMany={async () => {}}
      onDeleteMany={async () => {}}
    />
  )
}

/** The Totals tab, keeping its selection as the app does. */
function Totals({ initial }: { initial: RangeSelection }) {
  const [selection, setSelection] = useState(initial)
  return (
    <TotalsView
      {...none}
      selection={selection}
      onSelectionChange={(next) => {
        selected = next
        dates = covers(resolveRange(next, NOW, zone, SUNDAY))
        setSelection(next)
      }}
      range={resolveRange(selection, NOW, zone, SUNDAY)}
      batches={[]}
      onExport={async () => ({ saved: false, count: 0 })}
      onShowExport={() => {}}
      onShowTime={() => {}}
    />
  )
}

const chips = () => all('[role=group][aria-label="Date Range"] button')
/** The calendars have a Today button too, so chips are looked up among the chips. */
const chip = (name: string) => chips().find((c) => c.textContent === name)!
const pressed = () =>
  chips()
    .filter((c) => c.getAttribute('aria-pressed') === 'true')
    .map((c) => c.textContent)

/** The From or To field, by the start of its accessible name ("From: Tue, …"). */
const dateField = (name: 'From' | 'To') =>
  all('button').find((b) => b.getAttribute('aria-label')?.startsWith(`${name}: `))!
const customOpen = () => dateField('From').closest('[inert]') === null

/** Opens a field's calendar and clicks a day in the month it shows. */
function pickDay(name: 'From' | 'To', day: string) {
  const panel = dateField(name).nextElementSibling!
  const open = Object.assign(new Event('toggle'), { newState: 'open', oldState: 'closed' })
  act(() => panel.dispatchEvent(open))
  click(panel.querySelector(`[data-day="${day}"]`)!)
}

describe('Time', () => {
  const week: TimeSelection = { kind: 'period', period: 'week', offset: 0 }

  it.each([
    ['Today', { kind: 'period', period: 'day', offset: 0 }, '2026-03-10 to 2026-03-10'],
    ['This Week', { kind: 'period', period: 'week', offset: 0 }, '2026-03-08 to 2026-03-14'],
    ['Last Week', { kind: 'period', period: 'week', offset: -1 }, '2026-03-01 to 2026-03-07'],
    ['This Month', { kind: 'period', period: 'month', offset: 0 }, '2026-03-01 to 2026-03-31'],
    ['Last Month', { kind: 'period', period: 'month', offset: -1 }, '2026-02-01 to 2026-02-28'],
  ])('%s', (name, selection, range) => {
    render(<Time initial={{ kind: 'all' }} />)
    click(chip(name))
    expect(selected).toMatchObject(selection)
    expect(dates).toBe(range)
    expect(pressed()).toEqual([name])
    expect(customOpen()).toBe(false)
  })

  it('offers these chips, in this order', () => {
    render(<Time initial={week} />)
    expect(chips().map((c) => c.textContent)).toEqual([
      ...['Today', 'This Week', 'Last Week', 'This Month', 'Last Month', 'All Time', 'Custom'],
    ])
  })

  it('All Time has no arrows', () => {
    render(<Time initial={week} />)
    expect(button('Previous Week')).toBeTruthy()
    click('All Time')
    expect(selected).toEqual({ kind: 'all' })
    expect(pressed()).toEqual(['All Time'])
    expect(all('[aria-label="Previous Week"], [aria-label="Next Week"]')).toEqual([])
  })

  it('the arrows step a period at a time, and never past the current one', () => {
    render(<Time initial={week} />)
    expect(button('Next Week').disabled).toBe(true)
    click('Previous Week')
    expect(pressed()).toEqual(['Last Week'])
    click('Previous Week')
    expect(selected).toMatchObject({ kind: 'period', period: 'week', offset: -2 })
    expect(dates).toBe('2026-02-22 to 2026-02-28')
    expect(pressed()).toEqual([]) // no chip for two weeks ago
    click('Next Week')
    click('Next Week')
    expect(selected).toMatchObject({ kind: 'period', period: 'week', offset: 0 })
    expect(button('Next Week').disabled).toBe(true)
  })

  it.each<[string, TimeSelection, string, string]>([
    ['this week, up to today', week, '2026-03-08', TODAY],
    ['a past month', { kind: 'period', period: 'month', offset: -1 }, '2026-02-01', '2026-02-28'],
    ['All Time, as today', { kind: 'all' }, TODAY, TODAY],
  ])('Custom starts from %s', (_, initial, from, to) => {
    render(<Time initial={initial} />)
    expect(customOpen()).toBe(false)
    click('Custom')
    expect(selected).toEqual({ kind: 'custom', from, to })
    expect(pressed()).toEqual(['Custom'])
    expect(customOpen()).toBe(true)
  })

  it('changing one custom date keeps the other', () => {
    render(<Time initial={{ kind: 'custom', from: '2026-03-02', to: '2026-03-06' }} />)
    pickDay('From', '2026-03-04')
    expect(selected).toEqual({ kind: 'custom', from: '2026-03-04', to: '2026-03-06' })
    pickDay('To', '2026-03-09')
    expect(selected).toEqual({ kind: 'custom', from: '2026-03-04', to: '2026-03-09' })
    // Clicking Custom again changes nothing.
    click('Custom')
    expect(selected).toEqual({ kind: 'custom', from: '2026-03-04', to: '2026-03-09' })
  })
})

describe('Totals', () => {
  const month: RangeSelection = { kind: 'preset', preset: 'thisMonth' }

  it.each([
    ['Today', 'today', '2026-03-10 to 2026-03-10'],
    ['Yesterday', 'yesterday', '2026-03-09 to 2026-03-09'],
    ['This Week', 'thisWeek', '2026-03-08 to 2026-03-14'],
    ['Last Week', 'lastWeek', '2026-03-01 to 2026-03-07'],
    ['This Month', 'thisMonth', '2026-03-01 to 2026-03-31'],
    ['Last Month', 'lastMonth', '2026-02-01 to 2026-02-28'],
  ])('%s', (name, preset, range) => {
    render(<Totals initial={{ kind: 'preset', preset: 'allTime' }} />)
    click(chip(name))
    expect(selected).toEqual({ kind: 'preset', preset })
    expect(dates).toBe(range)
    expect(pressed()).toEqual([name])
    expect(customOpen()).toBe(false)
  })

  it('offers these chips, in this order, and no arrows', () => {
    render(<Totals initial={month} />)
    expect(chips().map((c) => c.textContent)).toEqual([
      ...['Today', 'Yesterday', 'This Week', 'Last Week'],
      ...['This Month', 'Last Month', 'All Time', 'Custom'],
    ])
    const arrows = all('[aria-label^="Previous "]').filter((b) => !b.closest('[popover]'))
    expect(arrows).toHaveLength(0)
  })

  it('All Time', () => {
    render(<Totals initial={month} />)
    click('All Time')
    expect(selected).toEqual({ kind: 'preset', preset: 'allTime' })
    expect(pressed()).toEqual(['All Time'])
  })

  it('Custom starts at today, whatever was shown', () => {
    render(<Totals initial={{ kind: 'preset', preset: 'lastMonth' }} />)
    click('Custom')
    expect(selected).toEqual({ kind: 'custom', from: TODAY, to: TODAY })
    expect(pressed()).toEqual(['Custom'])
    expect(customOpen()).toBe(true)
  })

  it('changing one custom date keeps the other', () => {
    render(<Totals initial={{ kind: 'custom', from: '2026-03-02', to: '2026-03-06' }} />)
    pickDay('From', '2026-03-04')
    expect(selected).toEqual({ kind: 'custom', from: '2026-03-04', to: '2026-03-06' })
    pickDay('To', '2026-03-09')
    expect(selected).toEqual({ kind: 'custom', from: '2026-03-04', to: '2026-03-09' })
  })
})
