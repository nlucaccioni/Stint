// SPDX-License-Identifier: GPL-3.0-or-later
// CSV export of sessions (SPEC.md §6). RFC 4180 quoting, CRLF line endings.
import { format } from 'date-fns'
import { tz } from '@date-fns/tz'
import { billingStatus } from './billing'
import {
  ALL_HOURLY,
  hourlyDuration,
  isFixedFee,
  isOverageBilled,
  type HourlyBilling,
} from './overage'
import { formatClock, formatDecimalHours } from './format'
import { ALL_TIME_RANGE } from './ranges'
import { sessionDuration } from './time'
import type { BillingBatch, Client, Project, Session } from './types'

export interface CsvInput {
  sessions: readonly Session[]
  projects: readonly Project[]
  clients: readonly Client[]
  batches: readonly BillingBatch[]
  /** IANA time zone for the date/time columns. */
  zone: string
  now: number
  /** Which time is billed by the hour, for fixed-fee projects' overage. */
  hourly?: HourlyBilling
}

const HEADER = [
  'Date',
  'Start',
  'End',
  'Duration',
  'Hours',
  'Client',
  'Project',
  'Note',
  'Billable',
  'Status',
  'Batch reference',
  'Overage',
]

export function sessionsToCsv(input: CsvInput): string {
  const projects = new Map(input.projects.map((p) => [p.id, p]))
  const clients = new Map(input.clients.map((c) => [c.id, c]))
  const batches = new Map(input.batches.map((b) => [b.id, b]))
  const opts = { in: tz(input.zone) }
  const hourly = input.hourly ?? ALL_HOURLY

  const rows = input.sessions
    .filter((s) => s.deletedAt === null)
    .toSorted((a, b) => a.startedAt - b.startedAt)
    .map((s) => {
      const project = projects.get(s.projectId)
      const client = project && clients.get(project.clientId)
      const ms = sessionDuration(s, input.now)
      // Fixed-fee time has no billable flag that counts.
      const fixed = isFixedFee(s, hourly)
      const status = billingStatus(s, batches)
      // Only overage is billed of a retainer session (or one billed with a month's overage).
      const overageMs = isOverageBilled(s, hourly)
        ? hourlyDuration(s, hourly, ALL_TIME_RANGE, input.now)
        : 0
      return [
        format(s.startedAt, 'yyyy-MM-dd', opts),
        format(s.startedAt, 'HH:mm:ss', opts),
        endCell(s, opts),
        formatClock(ms),
        formatDecimalHours(ms),
        text(client?.name ?? ''),
        text(project?.name ?? ''),
        text(s.note),
        fixed ? '' : s.billable ? 'yes' : 'no',
        // A session batched before its project became fixed-fee keeps its batch status.
        fixed && status === 'unbilled' ? 'fixed fee' : status,
        text(s.billingBatchId ? (batches.get(s.billingBatchId)?.reference ?? '') : ''),
        overageMs > 0 ? formatClock(overageMs) : '',
      ]
    })

  return [HEADER, ...rows].map((row) => row.map(quote).join(',')).join('\r\n') + '\r\n'
}

/**
 * The End column: a time, or a date and time when the session ends on a later
 * day than it started (past midnight), so the row can't be misread.
 */
function endCell(s: Session, opts: { in: ReturnType<typeof tz> }): string {
  if (s.endedAt === null) return ''
  const sameDay = format(s.endedAt, 'yyyy-MM-dd', opts) === format(s.startedAt, 'yyyy-MM-dd', opts)
  return format(s.endedAt, sameDay ? 'HH:mm:ss' : 'yyyy-MM-dd HH:mm:ss', opts)
}

/**
 * User-entered text. Spreadsheet apps run cells starting with = + - @ (or tab/CR)
 * as formulas, so prefix those with an apostrophe to keep them as plain text.
 */
function text(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
}

function quote(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value
}
