// SPDX-License-Identifier: GPL-3.0-or-later
// Totals for a chosen date range: headline figures, a client → project breakdown,
// and time per day. Everything is computed from sessions (core), never stored.
import { useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import {
  ALL_HOURLY,
  computeTotals,
  filterSessions,
  dailyTotals,
  formatClock,
  formatMoney,
  inListOrder,
  toLocalParts,
  type Client,
  type HourlyBilling,
  type Money,
  type Project,
  type RangePreset,
  type RangeSelection,
  type ScopeFilter,
  type SessionFilter,
  type BillingBatch,
  type Session,
  type TimeRange,
} from '@stint/core'
import { History } from 'lucide-react'
import { Button } from '../components/Button'
import { Card } from '../components/Card'
import tableStyles from '../components/Table.module.css'
import { DateInput } from '../components/DateInput'
import { SessionFilterSelects } from '../components/SessionFilterSelects'
import { useNow } from '../timer/useNow'
import styles from './TotalsView.module.css'

const PRESETS: { preset: RangePreset; label: string }[] = [
  { preset: 'today', label: 'Today' },
  { preset: 'yesterday', label: 'Yesterday' },
  { preset: 'thisWeek', label: 'This Week' },
  { preset: 'lastWeek', label: 'Last Week' },
  { preset: 'thisMonth', label: 'This Month' },
  { preset: 'lastMonth', label: 'Last Month' },
  { preset: 'allTime', label: 'All Time' },
]

/** Longest range that gets a per-day list. */
const MAX_DAYS_LISTED = 62

export interface TotalsViewProps {
  selection: RangeSelection
  onSelectionChange: (selection: RangeSelection) => void
  /** The selection resolved to times. */
  range: TimeRange
  /** Client/project and billing filters, as on the Time tab. */
  filter: SessionFilter
  onFilterChange: (filter: SessionFilter) => void
  /** For the billing filter (billed vs paid). */
  batches: readonly BillingBatch[]
  sessions: readonly Session[]
  projects: readonly Project[]
  clients: readonly Client[]
  zone: string
  /** Save the sessions in the current range as CSV (asks where to save). */
  onExport: () => Promise<{ saved: boolean; count: number }>
  /** Reveal the last exported file in Finder / Explorer. */
  onShowExport: () => void
  /** A client or project row: its time on the Time tab, for the same range. */
  onShowTime: (scope: ScopeFilter) => void
  /** Which time is billed by the hour (fixed-fee projects bill only retainer overage). */
  hourly?: HourlyBilling
}

export function TotalsView(props: TotalsViewProps) {
  const { selection, range, filter, projects, clients, zone, hourly = ALL_HOURLY } = props
  // The Billable filter shows exactly the time billed by the hour.
  const billableOnly = filter.billing === 'billable'
  const batchById = useMemo(() => new Map(props.batches.map((b) => [b.id, b])), [props.batches])
  const sessions = useMemo(
    () => filterSessions(props.sessions, filter, projects, batchById, hourly),
    [props.sessions, filter, projects, batchById, hourly],
  )
  const [exportStatus, setExportStatus] = useState<
    { kind: 'done'; count: number } | { kind: 'error'; message: string } | null
  >(null)
  const [exporting, setExporting] = useState(false)

  async function exportCsv() {
    setExporting(true)
    setExportStatus(null)
    try {
      const result = await props.onExport()
      if (result.saved) setExportStatus({ kind: 'done', count: result.count })
    } catch (e) {
      setExportStatus({ kind: 'error', message: e instanceof Error ? e.message : String(e) })
    } finally {
      setExporting(false)
    }
  }
  // A running timer keeps adding time, shown to the second.
  const now = useNow(sessions.some((s) => s.endedAt === null))

  const totals = useMemo(
    () => computeTotals({ sessions, projects, clients, range, now, hourly, billableOnly }),
    [sessions, projects, clients, range, now, hourly, billableOnly],
  )
  const days = useMemo(() => {
    const spanDays = (range.end - range.start) / 86_400_000
    return spanDays <= MAX_DAYS_LISTED
      ? dailyTotals(sessions, range, zone, now, hourly, billableOnly)
      : null
  }, [sessions, range, zone, now, billableOnly, hourly])

  const clientById = new Map(clients.map((c) => [c.id, c]))
  const projectById = new Map(projects.map((p) => [p.id, p]))
  const today = toLocalParts(now, zone).date
  const customFrom = selection.kind === 'custom' ? selection.from : today
  const customTo = selection.kind === 'custom' ? selection.to : today

  return (
    <section className={styles.view}>
      <header className={styles.header}>
        <h1 className={styles.heading}>Totals</h1>
        <span className={styles.range}>
          {selection.kind === 'preset' && selection.preset === 'allTime'
            ? 'All Time'
            : rangeLabel(range, zone)}
        </span>
        <span className={styles.spacer} />
        {/* The client/project and billing filters, beside Export (which follows them). */}
        <SessionFilterSelects
          filter={filter}
          onChange={props.onFilterChange}
          clients={clients}
          projects={projects}
          compact
        />
        {exportStatus?.kind === 'done' && (
          <span className={styles.exported} role="status">
            Exported {exportStatus.count} {exportStatus.count === 1 ? 'session' : 'sessions'}.{' '}
            <Button size="sm" variant="ghost" onClick={props.onShowExport}>
              Show File
            </Button>
          </span>
        )}
        {exportStatus?.kind === 'error' && (
          <span className={styles.exportError} role="alert">
            {exportStatus.message}
          </span>
        )}
        <Button onClick={() => void exportCsv()} disabled={exporting}>
          Export CSV
        </Button>
      </header>

      <div className={styles.rangePicker}>
        <div className={styles.filters} role="group" aria-label="Date Range">
          {PRESETS.map(({ preset, label }) => (
            <button
              key={preset}
              type="button"
              className={styles.chip}
              aria-pressed={selection.kind === 'preset' && selection.preset === preset}
              onClick={() => props.onSelectionChange({ kind: 'preset', preset })}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            className={styles.chip}
            aria-pressed={selection.kind === 'custom'}
            onClick={() =>
              props.onSelectionChange({ kind: 'custom', from: customFrom, to: customTo })
            }
          >
            Custom
          </button>
        </div>
        {/* Its own row under the chips, starting at the left edge. Always in the
            page so it can slide open (and push the content down) when Custom is
            chosen; inert while closed so it can't be tabbed into. */}
        <div
          className={styles.customReveal}
          data-open={selection.kind === 'custom' || undefined}
          inert={selection.kind !== 'custom'}
        >
          <div className={styles.customRevealInner}>
            <div className={styles.custom}>
              <DateInput
                aria-label="From"
                value={customFrom}
                onChange={(from) => props.onSelectionChange({ kind: 'custom', from, to: customTo })}
              />
              <span aria-hidden>–</span>
              <DateInput
                aria-label="To"
                value={customTo}
                onChange={(to) => props.onSelectionChange({ kind: 'custom', from: customFrom, to })}
              />
            </div>
          </div>
        </div>
      </div>

      <div className={styles.tiles}>
        <Tile label="Total Time" value={formatClock(totals.ms)} />
        <Tile label="Billable Time" value={formatClock(totals.billableMs)} />
        <Tile
          label="Billable Amount"
          value={
            totals.amounts.length === 0
              ? '—'
              : totals.amounts.map((m) => formatMoney(m.cents, m.currency))
          }
        />
      </div>

      <Card
        compact
        title="By Client and Project"
        empty={
          totals.byClient.length === 0 &&
          (props.sessions.length === 0
            ? 'No time recorded in this range.'
            : 'No time matches these filters.')
        }
      >
        <table className={tableStyles.table}>
          <thead>
            <tr>
              <th scope="col">Client / Project</th>
              <th scope="col" className={tableStyles.num}>
                Time
              </th>
              <th scope="col" className={tableStyles.num}>
                Billable
              </th>
              <th scope="col" className={tableStyles.num}>
                Amount
              </th>
              <th scope="col" className={styles.showTimeCol}>
                <span className={styles.visuallyHidden}>Show Time</span>
              </th>
            </tr>
          </thead>
          {inListOrder(totals.byClient, clients, (ct) => ct.clientId).map((ct) => {
            const client = clientById.get(ct.clientId)
            const own = inListOrder(
              totals.byProject.filter((pt) => pt.clientId === ct.clientId),
              projects,
              (pt) => pt.projectId,
            )
            return (
              <tbody key={ct.clientId}>
                <tr
                  className={`${styles.clientRow} ${styles.linkRow}`}
                  onClick={() => props.onShowTime({ kind: 'client', id: ct.clientId })}
                >
                  <th scope="row">
                    <Name color={client?.color}>{client?.name ?? 'Unknown Client'}</Name>
                  </th>
                  <td className={tableStyles.num}>{formatClock(ct.ms)}</td>
                  <td className={tableStyles.num}>{formatClock(ct.billableMs)}</td>
                  <td className={tableStyles.num}>{amountsLabel(ct.amounts)}</td>
                  <ShowTimeCell
                    name={client?.name ?? 'this client'}
                    onShow={() => props.onShowTime({ kind: 'client', id: ct.clientId })}
                  />
                </tr>
                {own.map((pt) => {
                  const project = projectById.get(pt.projectId)
                  return (
                    <tr
                      key={pt.projectId}
                      className={`${styles.projectRow} ${styles.linkRow}`}
                      onClick={() => props.onShowTime({ kind: 'project', id: pt.projectId })}
                    >
                      <th scope="row">
                        <Name color={client?.color}>{project?.name ?? 'Unknown Project'}</Name>
                      </th>
                      <td className={tableStyles.num}>{formatClock(pt.ms)}</td>
                      <td className={tableStyles.num}>{formatClock(pt.billableMs)}</td>
                      <td className={tableStyles.num}>{amountsLabel(pt.amounts)}</td>
                      <ShowTimeCell
                        name={project?.name ?? 'this project'}
                        onShow={() => props.onShowTime({ kind: 'project', id: pt.projectId })}
                      />
                    </tr>
                  )
                })}
              </tbody>
            )
          })}
        </table>
      </Card>

      {days && days.length > 1 && totals.ms > 0 && (
        <Card compact title="By Day">
          <table className={tableStyles.table}>
            <thead>
              <tr>
                <th scope="col">Day</th>
                <th scope="col" className={tableStyles.num}>
                  Time
                </th>
              </tr>
            </thead>
            <tbody>
              {days.map((d) => (
                <tr key={d.start} className={d.ms === 0 ? styles.emptyDay : undefined}>
                  <th scope="row">{dayLabel(d.start, zone)}</th>
                  <td className={tableStyles.num}>{formatClock(d.ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </section>
  )
}

/**
 * The row's History button. The whole row is clickable with a mouse; this is the
 * part that takes keyboard focus and has a name for screen readers.
 */
function ShowTimeCell({ name, onShow }: { name: string; onShow: () => void }) {
  return (
    <td className={styles.showTimeCol}>
      <button
        type="button"
        className={styles.showTime}
        aria-label={`Show Time for ${name}`}
        title="Show Time"
        onClick={(e) => {
          e.stopPropagation() // the row's own click would open it a second time
          onShow()
        }}
      >
        <History aria-hidden />
      </button>
    </td>
  )
}

/** A headline figure. Several values (one per currency) stack, one per line. */
function Tile({ label, value }: { label: string; value: string | string[] }) {
  const values = Array.isArray(value) ? value : [value]
  return (
    <div className={styles.tile}>
      <span className={styles.tileLabel}>{label}</span>
      {values.map((v) => (
        <span key={v} className={styles.tileValue} data-several={values.length > 1 || undefined}>
          {v}
        </span>
      ))}
    </div>
  )
}

function Name({ color, children }: { color: string | undefined; children: ReactNode }) {
  return (
    <span className={styles.name}>
      <span
        className={styles.swatch}
        style={{ '--client-color': color } as CSSProperties}
        aria-hidden
      />
      {children}
    </span>
  )
}

/** Amounts are per currency and never added together across currencies. */
function amountsLabel(amounts: readonly Money[]): string {
  if (amounts.length === 0) return '—'
  return amounts.map((m) => formatMoney(m.cents, m.currency)).join(' + ')
}

function rangeLabel(range: TimeRange, zone: string): string {
  const fmt = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: zone,
  })
  const first = fmt.format(range.start)
  const last = fmt.format(range.end - 1)
  return first === last ? first : `${first} – ${last}`
}

function dayLabel(dayStart: number, zone: string): string {
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: zone,
  }).format(dayStart)
}
