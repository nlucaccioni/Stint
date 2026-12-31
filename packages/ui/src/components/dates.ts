// SPDX-License-Identifier: GPL-3.0-or-later
// Dates as the app writes them, in the user's language and the given time zone.
import type { TimeRange } from '@stint/core'

const FORMATS = {
  /** "Mar 10, 2026" */
  day: { month: 'short', day: 'numeric', year: 'numeric' },
  /** "Mar 10" */
  shortDay: { month: 'short', day: 'numeric' },
  /** "March" */
  month: { month: 'long' },
  /** "March 2026" */
  monthYear: { month: 'long', year: 'numeric' },
} satisfies Record<string, Intl.DateTimeFormatOptions>

// Making a formatter is slow and lists format a date per row, so each is kept.
const formatters = new Map<string, Intl.DateTimeFormat>()

export function formatDate(ms: number, zone: string, format: keyof typeof FORMATS): string {
  const key = `${format} ${zone}`
  let f = formatters.get(key)
  if (!f) {
    f = new Intl.DateTimeFormat(undefined, { ...FORMATS[format], timeZone: zone })
    formatters.set(key, f)
  }
  return f.format(ms)
}

/** "Mar 10, 2026" */
export const formatDay = (ms: number, zone: string) => formatDate(ms, zone, 'day')

/** "Nov 3, 2026 – Nov 9, 2026", or one date for a single day. */
export function formatDayRange(range: TimeRange, zone: string): string {
  const first = formatDay(range.start, zone)
  const last = formatDay(range.end - 1, zone)
  return first === last ? first : `${first} – ${last}`
}
