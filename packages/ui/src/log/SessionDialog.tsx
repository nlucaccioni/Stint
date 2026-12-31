// SPDX-License-Identifier: GPL-3.0-or-later
// Add a manual entry, or edit a recorded session: project, date, times, note,
// billable. Also split and delete. Warns (but allows) overlapping time.
import { useEffect, useState, type FormEvent } from 'react'
import {
  canTakeTime,
  changedTimes,
  dayRange,
  formatClock,
  fromLocalParts,
  localSpan,
  toLocalParts,
  ALL_HOURLY,
  sessionMonthStarts,
  type BillingBatch,
  type Client,
  type HourlyBilling,
  type Project,
  type Session,
  type SessionEdits,
} from '@stint/core'
import { Lock } from 'lucide-react'
import { Button } from '../components/Button'
import { Dialog } from '../components/Dialog'
import { DateInput } from '../components/DateInput'
import { Checkbox, Field } from '../components/Field'
import { Select } from '../components/Select'
import { DateTimeInput, TimeInput } from '../components/TimeInput'
import { DeleteAction } from '../catalog/DeleteAction'
import formStyles from '../components/Form.module.css'
import { useSubmit } from '../components/useSubmit'
import { LOCK_REASON, monthNames, overageUnlockNote } from '../billing/overage'
import styles from './SessionDialog.module.css'

export interface NewSessionValues {
  projectId: string
  startedAt: number
  endedAt: number
  note: string
  billable: boolean
}

export interface OverlapCheck {
  id?: string
  startedAt: number
  endedAt: number | null
}

export interface SessionDialogProps {
  /** Omit to add a manual entry. */
  session?: Session
  projects: readonly Project[]
  clients: readonly Client[]
  zone: string
  /** Default date for a new entry ("2026-03-10"). */
  defaultDate: string
  /** Project a new entry starts on (from the Time tab's filter); none if omitted. */
  defaultProjectId?: string
  checkOverlaps: (query: OverlapCheck) => Promise<Session[]>
  onCreate: (values: NewSessionValues) => Promise<unknown>
  onUpdate: (id: string, edits: SessionEdits) => Promise<unknown>
  onSplit: (id: string, at: number) => Promise<unknown>
  onDelete: (id: string) => Promise<unknown>
  /** Take a billed session out of its batch so it can be edited. */
  onUnlock: (id: string) => Promise<unknown>
  /** The batch a billed session belongs to (for the read-only view). */
  batch?: BillingBatch | null
  /** Its batch's sessions and which time is billed by the hour: a session billed
      as a month's overage unlocks with the whole month. */
  batchSessions: readonly Session[]
  hourly?: HourlyBilling
  onClose: () => void
}

export function SessionDialog(props: SessionDialogProps) {
  // Billed sessions are read-only until deliberately unlocked (SPEC.md §6 "Locking").
  if (props.session?.billingBatchId) {
    return <LockedSession {...props} session={props.session} />
  }
  return <EditableSession {...props} />
}

function LockedSession(props: SessionDialogProps & { session: Session }) {
  const { session: s, zone, batch } = props
  const project = props.projects.find((p) => p.id === s.projectId)
  const client = props.clients.find((c) => c.id === project?.clientId)
  const [error, setError] = useState<string | null>(null)
  const start = toLocalParts(s.startedAt, zone)
  const end = s.endedAt === null ? 'now' : toLocalParts(s.endedAt, zone).time
  const status = batch?.paidAt != null ? 'paid' : 'billed'
  // Month names drop the year in the current year.
  const [openedAt] = useState(() => Date.now())
  const reference = batch?.reference ? ` (${batch.reference})` : ''
  const hourly = props.hourly ?? ALL_HOURLY
  const months = monthNames(sessionMonthStarts(s, hourly), zone, openedAt)
  return (
    <Dialog title="Billed Time" onClose={props.onClose}>
      <div className={formStyles.form}>
        <p className={styles.locked}>
          <Lock size={14} aria-hidden />{' '}
          {s.billedOverage
            ? `This time is ${status} with ${months}’s overage${reference}. Billing a month’s ` +
              `overage locks all its sessions, ${LOCK_REASON}.`
            : `This time is ${status}${reference}, so it can’t be changed. Unlock it to edit: ` +
              'it’s removed from the batch and becomes unbilled.'}
        </p>
        <dl className={styles.details}>
          <dt>Project</dt>
          <dd>
            {project?.name ?? 'Unknown project'}
            {client && ` · ${client.name}`}
          </dd>
          <dt>When</dt>
          <dd>
            {start.date}, {start.time}–{end} (
            {formatClock((s.endedAt ?? s.startedAt) - s.startedAt)})
          </dd>
          {s.note && (
            <>
              <dt>Note</dt>
              <dd>{s.note}</dd>
            </>
          )}
        </dl>
        <DeleteAction
          kind="session"
          onError={setError}
          label="Unlock to Edit…"
          confirmLabel="Unlock"
          warning=""
          deletion={{
            allowed: true,
            question: s.billedOverage
              ? overageUnlockNote({
                  session: s,
                  batchSessions: props.batchSessions,
                  hourly,
                  projectName: project?.name ?? 'this project',
                  zone,
                  now: openedAt,
                })
              : 'Remove this session from its batch?',
            onDelete: async () => {
              await props.onUnlock(s.id)
              props.onClose()
            },
          }}
        />
        {error && (
          <p className={formStyles.error} role="alert">
            {error}
          </p>
        )}
        <div className={formStyles.actions}>
          <Button onClick={props.onClose}>Close</Button>
        </div>
      </div>
    </Dialog>
  )
}

function EditableSession(props: SessionDialogProps) {
  const { session, projects, clients, zone } = props
  const running = session?.endedAt === null
  const start = session ? toLocalParts(session.startedAt, zone) : null
  const end = session?.endedAt != null ? toLocalParts(session.endedAt, zone) : null

  // Projects that can take time, and the one this time is already on.
  const clientById = new Map(clients.map((c) => [c.id, c]))
  const startable = projects.filter((p) => {
    const client = clientById.get(p.clientId)
    return p.id === session?.projectId || (client && canTakeTime(p, client))
  })
  const [projectId, setProjectId] = useState(
    session?.projectId ?? startable.find((p) => p.id === props.defaultProjectId)?.id ?? '',
  )
  const [date, setDate] = useState(start?.date ?? props.defaultDate)
  const [startTime, setStartTime] = useState(start?.time ?? '09:00')
  const [endTime, setEndTime] = useState(end?.time ?? '10:00')
  // A session ending more than a day after its start date (a timer left on over a
  // weekend) gets its own end date; otherwise the end is on the start date or, if
  // earlier than the start, the next day.
  const [multiDay] = useState(() => {
    if (!session || !start || !end) return false
    const nextDay = toLocalParts(dayRange(session.startedAt, zone).end, zone).date
    return end.date !== start.date && end.date !== nextDay
  })
  const [endDate, setEndDate] = useState(end?.date ?? props.defaultDate)
  const [note, setNote] = useState(session?.note ?? '')
  const [billable, setBillable] = useState(
    session?.billable ?? projects.find((p) => p.id === projectId)?.billableByDefault ?? true,
  )
  const [overlaps, setOverlaps] = useState<Session[]>([])
  const [splitting, setSplitting] = useState(false)
  const { saving, error, setError, run } = useSubmit()

  // The span as typed. A running session has no end yet.
  const span = running
    ? { startedAt: fromLocalParts(date, startTime, zone), endedAt: null }
    : multiDay
      ? {
          startedAt: fromLocalParts(date, startTime, zone),
          endedAt: fromLocalParts(endDate, endTime, zone),
        }
      : localSpan(date, startTime, endTime, zone)
  const valid = !Number.isNaN(span.startedAt) && !Number.isNaN(span.endedAt ?? 0)
  const overnight =
    !running &&
    !multiDay &&
    valid &&
    toLocalParts(span.endedAt!, zone).date !== toLocalParts(span.startedAt, zone).date

  // Look for overlaps shortly after the times stop changing.
  const { checkOverlaps } = props
  const sessionId = session?.id
  useEffect(() => {
    if (!valid) return
    let active = true
    const timer = setTimeout(() => {
      checkOverlaps({ id: sessionId, startedAt: span.startedAt, endedAt: span.endedAt })
        .then((found) => active && setOverlaps(found))
        .catch(() => active && setOverlaps([]))
    }, 250)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [checkOverlaps, sessionId, span.startedAt, span.endedAt, valid])

  /** Editing the times makes any earlier error out of date. */
  function onTime(set: (v: string) => void) {
    return (value: string) => {
      set(value)
      setError(null)
    }
  }

  function pickProject(id: string) {
    setProjectId(id)
    // New entries follow the project's billable default.
    if (!session) setBillable(projects.find((p) => p.id === id)?.billableByDefault ?? true)
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    void run(async () => {
      if (!valid) throw new Error('Enter a valid date and times.')
      if (session) {
        // Times are shown to the minute; only send the ones that were changed, so
        // an untouched time keeps its seconds.
        await props.onUpdate(session.id, {
          projectId,
          ...changedTimes(session, span, zone),
          note,
          billable,
        })
      } else {
        await props.onCreate({
          projectId,
          startedAt: span.startedAt,
          endedAt: span.endedAt!,
          note,
          billable,
        })
      }
      props.onClose()
    })
  }

  const projectLabel = (id: string) => {
    const p = projects.find((x) => x.id === id)
    const c = clients.find((x) => x.id === p?.clientId)
    return p ? `${p.name} (${c?.name ?? '?'})` : 'Unknown project'
  }

  return (
    <Dialog title={session ? 'Edit Time' : 'Add Time'} onClose={props.onClose}>
      <form className={formStyles.form} onSubmit={submit}>
        <Field label="Project">
          <Select
            value={projectId}
            placeholder="Choose a Project"
            onChange={pickProject}
            options={clients.flatMap((client) =>
              startable
                .filter((p) => p.clientId === client.id)
                .map((p) => ({ value: p.id, label: p.name, group: client.name })),
            )}
          />
        </Field>

        <div className={formStyles.row}>
          <div className={formStyles.grow}>
            <Field label="Date">
              <DateInput value={date} onChange={onTime(setDate)} />
            </Field>
          </div>
          <Field label="Start">
            <TimeInput value={startTime} onChange={onTime(setStartTime)} required />
          </Field>
          <Field label="End">
            {running ? (
              <input value="Running" disabled />
            ) : multiDay ? (
              <DateTimeInput
                value={`${endDate}T${endTime}`}
                onChange={onTime((v) => {
                  const [d = '', t = ''] = v.split('T')
                  setEndDate(d)
                  setEndTime(t)
                })}
              />
            ) : (
              <TimeInput value={endTime} onChange={onTime(setEndTime)} required />
            )}
          </Field>
        </div>
        {valid && !running && (
          <p className={formStyles.note}>
            {formatClock(span.endedAt! - span.startedAt)}
            {overnight && ' · ends the next day'}
          </p>
        )}

        <Field label="Note">
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" />
        </Field>
        {/* A fixed-fee project's sessions carry no money, so Billable is hidden (and kept). */}
        {projects.find((p) => p.id === projectId)?.billingType !== 'fixed' && (
          <Checkbox
            label="Billable"
            checked={billable}
            onChange={(e) => setBillable(e.target.checked)}
          />
        )}

        {overlaps.length > 0 && (
          <div className={styles.warning} role="status">
            Overlaps with{' '}
            {overlaps
              .map((s) => {
                const a = toLocalParts(s.startedAt, zone)
                const b = s.endedAt === null ? 'now' : toLocalParts(s.endedAt, zone).time
                return `${projectLabel(s.projectId)} ${a.time}–${b}`
              })
              .join(', ')}
            . You can still save.
          </div>
        )}

        {session && splitting && (
          <SplitRow
            session={session}
            zone={zone}
            onCancel={() => setSplitting(false)}
            onSplit={(at) =>
              run(async () => {
                await props.onSplit(session.id, at)
                props.onClose()
              })
            }
          />
        )}

        {session && !splitting && (
          <div className={styles.secondary}>
            <Button size="sm" onClick={() => setSplitting(true)}>
              Split…
            </Button>
            <DeleteAction
              kind="session"
              onError={setError}
              deletion={{
                allowed: true,
                question: 'Delete this time entry?',
                onDelete: async () => {
                  await props.onDelete(session.id)
                  props.onClose()
                },
              }}
            />
          </div>
        )}

        {error && (
          <p className={formStyles.error} role="alert">
            {error}
          </p>
        )}
        <div className={formStyles.actions}>
          <Button onClick={props.onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={saving || !projectId}>
            {session ? 'Save' : 'Add Time'}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

function SplitRow(props: {
  session: Session
  zone: string
  onSplit: (at: number) => void
  onCancel: () => void
}) {
  const { session, zone } = props
  // Default to the middle of the session (or of start..now if running).
  const [value, setValue] = useState(() => {
    const end = session.endedAt ?? Date.now()
    const mid = toLocalParts(session.startedAt + (end - session.startedAt) / 2, zone)
    return `${mid.date}T${mid.time}`
  })
  const [date, time] = value.split('T')
  return (
    <div className={styles.split}>
      <Field label="Split At" hint="The first part keeps this entry; the rest becomes a new one.">
        <DateTimeInput value={value} onChange={setValue} />
      </Field>
      <div className={styles.splitActions}>
        <Button size="sm" onClick={props.onCancel}>
          Cancel
        </Button>
        <Button
          size="sm"
          variant="primary"
          onClick={() => props.onSplit(fromLocalParts(date ?? '', time ?? '', zone))}
        >
          Split
        </Button>
      </div>
    </div>
  )
}
