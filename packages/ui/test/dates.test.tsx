// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, it } from 'vitest'
import { formatDate, formatDayRange } from '../src/components/dates'

// Late on Dec 31 in New York, already Jan 1 in UTC.
const NYE = Date.UTC(2027, 0, 1, 3)
const day = (y: number, m: number, d: number) => Date.UTC(y, m, d)

it('uses the given time zone, also after formatting in another one', () => {
  expect(formatDate(NYE, 'America/New_York', 'day')).toMatch(/31.*2026/)
  expect(formatDate(NYE, 'UTC', 'day')).toMatch(/1.*2027/)
  expect(formatDate(NYE, 'America/New_York', 'day')).toMatch(/31.*2026/)
})

it('writes a range as its first and last day, or one date for a single day', () => {
  const [first, last] = [day(2026, 10, 3), day(2026, 10, 9)]
  const text = (ms: number) => formatDate(ms, 'UTC', 'day')
  // Ranges end just after their last day.
  expect(formatDayRange({ start: first, end: day(2026, 10, 10) }, 'UTC')).toBe(
    `${text(first)} – ${text(last)}`,
  )
  expect(formatDayRange({ start: first, end: day(2026, 10, 4) }, 'UTC')).toBe(text(first))
})
