// SPDX-License-Identifier: GPL-3.0-or-later
// One billing batch: what it billed per project, its sessions, details, paid
// status, and the deliberate actions that change what's billed (unlock one
// session, add more, un-bill all).
import { useState, type CSSProperties, type FormEvent } from 'react'
import { LockOpen } from 'lucide-react'
import {
  batchCandidates,
  batchZone,
  billingLines,
  billingSummary,
  formatClock,
  formatMoney,
  fromLocalParts,
  monthSessions,
  toLocalParts,
  unlockedTogether,
  type BatchEdits,
  type BillingBatch,
  type Client,
  type Project,
  type Session,
} from '@stint/core'
import { Button } from '../components/Button'
import { Dialog } from '../components/Dialog'
import { DateInput } from '../components/DateInput'
import { Field } from '../components/Field'
import { useDragTick } from '../components/useDragTick'
import formStyles from '../catalog/Form.module.css'
import { useSubmit } from '../catalog/useSubmit'
import { DeleteAction } from '../catalog/DeleteAction'
import { useNow } from '../timer/useNow'
import { amountLabel, formatDay, roundingLabel } from './format'
import { SessionLine, SessionTick } from './SessionLine'
import { monthNames, OverageLine, overageLabel, type OverageContext } from './overage'
import styles from './BillingView.module.css'

export interface BatchDialogActions {
  onUpdateBatch: (id: string, edits: BatchEdits) => Promise<unknown>
  onAddToBatch: (id: string, sessionIds: string[], overageMonths?: string[]) => Promise<unknown>
  onUnlockSession: (sessionId: string) => Promise<unknown>
  onUnbillBatch: (id: string) => Promise<unknown>
}

export interface BatchDialogProps extends BatchDialogActions {
  batch: BillingBatch
  client: Client
  projects: readonly Project[]
  /** Sessions in this batch. */
  sessions: readonly Session[]
  unbilledSessions: readonly Session[]
  overage: OverageContext
  zone: string
  onClose: () => void
}

export function BatchDialog(props: BatchDialogProps) {
  const { batch, client, projects, sessions, overage, zone } = props
  const now = useNow(true, 60_000)
  const today = toLocalParts(now, zone).date
  const isPaid = batch.paidAt !== null
  const rounding = {
    minutes: batch.roundingMinutes,
    mode: batch.roundingMode,
    scope: batch.roundingScope,
  }
  // Days are counted where the batch was billed (older batches: here and now).
  const daysZone = batchZone(batch, zone)
  const { hourly } = overage
  const summary = billingSummary(sessions, projects, client, rounding, now, daysZone, hourly)
  const lines = billingLines(sessions, projects, client, rounding, now, daysZone, hourly)
  const projectById = new Map(projects.map((p) => [p.id, p]))
  // A batch for one project: shown in the title, and only that project's time can be added.
  const onlyProject =
    sessions.length > 0 && sessions.every((s) => s.projectId === sessions[0]!.projectId)
      ? projectById.get(sessions[0]!.projectId)
      : undefined

  const [reference, setReference] = useState(batch.reference)
  const [note, setNote] = useState(batch.note)
  const savedBilledOn = toLocalParts(batch.billedAt, zone).date
  const [billedOn, setBilledOn] = useState(savedBilledOn)
  const [paidOn, setPaidOn] = useState(today)
  const [unlocking, setUnlocking] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const { saving, error, setError, run } = useSubmit()

  const day = (date: string) => {
    const ms = fromLocalParts(date, '12:00', zone)
    if (Number.isNaN(ms)) throw new Error('Choose a date.')
    return ms
  }

  // Paid before it was billed is almost always a typo, but can be real (a deposit
  // paid up front), so it's a warning the user can go past, not an error.
  const paidDay = isPaid ? toLocalParts(batch.paidAt!, zone).date : paidOn
  const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d)
  const paidBeforeBilled = isDate(paidDay) && isDate(billedOn) && paidDay < billedOn

  /**
   * The details as typed. Billed On only if it changed: re-saving it would move
   * the billed time to noon, in today's time zone.
   */
  function details(): BatchEdits {
    return {
      reference,
      note,
      ...(billedOn !== savedBilledOn ? { billedAt: day(billedOn) } : {}),
    }
  }

  /**
   * Mark Paid / Mark Unpaid finish with the batch, so they close the dialog. They
   * save the details too, so nothing typed before the click is lost. (A function,
   * so a bad Paid On date is reported by run like any other error.)
   */
  function setPaid(paidAt: () => number | null) {
    void run(async () => {
      await props.onUpdateBatch(batch.id, { ...details(), paidAt: paidAt() })
      props.onClose()
    })
  }

  /**
   * What unlocking a session does. Overage is unlocked a month at a time, so
   * the note says how many sessions go with it and what leaves the batch.
   */
  function unlockNote(sessionId: string): string {
    const session = sessions.find((s) => s.id === sessionId)
    if (!session?.billedOverage) {
      return 'Unlocking removes this session from the batch so it can be edited. It becomes unbilled.'
    }
    const released = unlockedTogether(session, sessions, hourly)
    const starts = new Set(
      released.flatMap((s) => (hourly.months.get(s.id) ?? []).map((m) => m.start)),
    )
    const names = monthNames([...starts], zone, now)
    const project = projectById.get(session.projectId)?.name ?? 'this project'
    const out = lines.filter(
      (l) =>
        l.projectId === session.projectId && l.overageMonth !== null && starts.has(l.overageMonth),
    )
    const ms = out.reduce((n, l) => n + l.billedMs, 0)
    const cents = out.every((l) => l.amountCents !== null)
      ? out.reduce((n, l) => n + l.amountCents!, 0)
      : null
    const figures = `${formatClock(ms)}${cents === null ? '' : ` · ${formatMoney(cents, client.currency)}`}`
    const which =
      released.length === 1
        ? 'this session'
        : `all ${released.length} ${names} sessions on ${project}`
    return (
      `Unlocking this session unlocks ${which} and takes ${names}’s overage (${figures}) out ` +
      'of this batch.'
    )
  }

  function save(e: FormEvent) {
    e.preventDefault()
    void run(() => props.onUpdateBatch(batch.id, details()).then(() => {}))
  }

  return (
    <Dialog
      title={[client.name, onlyProject?.name, batch.reference || undefined]
        .filter(Boolean)
        .join(' · ')}
      onClose={props.onClose}
      wide
    >
      <form className={`${formStyles.form} ${styles.fill}`} onSubmit={save}>
        <div className={`${formStyles.form} ${styles.body}`}>
          <p className={formStyles.note}>
            {isPaid
              ? `Paid on ${formatDay(batch.paidAt!, zone)}.`
              : `Billed ${formatDay(batch.billedAt, zone)}, waiting for payment.`}
            {batch.roundingMinutes > 0 && ` ${capitalize(roundingLabel(rounding))}.`}
          </p>

          <section className={styles.billedFor} aria-label="Billed For">
            <h3 className={styles.billedForTitle}>Billed For</h3>
            <table className={styles.lines}>
              <tbody>
                {lines.map((line) => (
                  <tr key={`${line.projectId}|${line.rateCents}|${line.overageMonth}`}>
                    <th scope="row">
                      {projectById.get(line.projectId)?.name ?? 'Unknown Project'}
                      {line.overageMonth !== null && (
                        <span className={styles.muted}>
                          {' '}
                          · {overageLabel(line.overageMonth, zone, now)}
                        </span>
                      )}
                    </th>
                    <td className={styles.muted}>
                      {line.rateCents === null
                        ? 'No Rate'
                        : `${formatMoney(line.rateCents, client.currency)}/hr`}
                    </td>
                    <td className={styles.num}>{formatClock(line.billedMs)}</td>
                    <td className={styles.num}>
                      {line.amountCents === null
                        ? '—'
                        : formatMoney(line.amountCents, client.currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">Total</th>
                  <td className={styles.muted}>
                    {summary.count} {summary.count === 1 ? 'session' : 'sessions'}
                  </td>
                  <td className={styles.num}>{formatClock(summary.billedMs)}</td>
                  <td className={styles.num}>{amountLabel(summary.amount)}</td>
                </tr>
              </tfoot>
            </table>
          </section>

          <ul
            className={styles.sessions}
            style={rowsStyle(sessions.length)}
            aria-label="Sessions in This Batch"
          >
            {sessions.map((s) => (
              <SessionLine
                key={s.id}
                session={s}
                project={projectById.get(s.projectId)}
                zone={zone}
                now={now}
                after={
                  unlocking === s.id ? (
                    <>
                      <Button size="sm" onClick={() => setUnlocking(null)}>
                        Keep
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() =>
                          void run(() => props.onUnlockSession(s.id).then(() => setUnlocking(null)))
                        }
                      >
                        Unlock
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="sm"
                      variant="ghost"
                      title="Remove from this batch so it can be edited"
                      aria-label="Unlock"
                      onClick={() => setUnlocking(s.id)}
                    >
                      <LockOpen size={14} />
                    </Button>
                  )
                }
              />
            ))}
          </ul>
          {unlocking && <p className={formStyles.note}>{unlockNote(unlocking)}</p>}
          {!isPaid && adding && (
            <AddSessions
              batch={batch}
              client={client}
              project={onlyProject}
              projects={projects}
              unbilledSessions={props.unbilledSessions}
              overage={overage}
              zone={zone}
              now={now}
              onAdd={(ids, months) =>
                run(() => props.onAddToBatch(batch.id, ids, months).then(() => setAdding(false)))
              }
              onCancel={() => setAdding(false)}
            />
          )}

          <div className={formStyles.row}>
            <div className={formStyles.grow}>
              <Field label="Reference">
                <input value={reference} onChange={(e) => setReference(e.target.value)} />
              </Field>
            </div>
            <Field label="Billed On">
              <DateInput value={billedOn} onChange={setBilledOn} />
            </Field>
          </div>
          <Field label="Note">
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" />
          </Field>

          {!isPaid && (
            <div className={styles.paidRow}>
              <Field label="Paid On">
                <DateInput value={paidOn} onChange={setPaidOn} />
              </Field>
              {/* Same height as the date box, so the buttons sit centered on it. */}
              {!adding && (
                <div className={styles.paidActions}>
                  <Button onClick={() => setAdding(true)}>Add Sessions</Button>
                </div>
              )}
              <div className={`${styles.paidActions} ${styles.unbill}`}>
                <DeleteAction
                  kind="session"
                  onError={setError}
                  deletion={{
                    allowed: true,
                    question: 'Un-bill this batch? All its sessions become unbilled again.',
                    onDelete: async () => {
                      await props.onUnbillBatch(batch.id)
                      props.onClose()
                    },
                  }}
                  label="Un-bill Batch"
                  confirmLabel="Un-bill"
                  warning=""
                />
              </div>
            </div>
          )}

          {paidBeforeBilled && (
            <p className={styles.datesWarning} role="status">
              {isPaid ? 'Paid' : 'Paid On'} ({formatDay(day(paidDay), zone)}) is before Billed On (
              {formatDay(day(billedOn), zone)}). Check the dates, or go ahead if that’s right.
            </p>
          )}
          {error && (
            <p className={formStyles.error} role="alert">
              {error}
            </p>
          )}
        </div>
        {/* Mark Paid / Unpaid on the left, the dialog's own actions on the right. */}
        <div className={styles.dialogActions}>
          {isPaid ? (
            <Button onClick={() => setPaid(() => null)}>Mark Unpaid</Button>
          ) : (
            <Button onClick={() => setPaid(() => day(paidOn))}>
              {paidBeforeBilled ? 'Mark Paid Anyway' : 'Mark Paid'}
            </Button>
          )}
          <div className={formStyles.actions}>
            <Button onClick={props.onClose}>Close</Button>
            <Button type="submit" variant="primary" disabled={saving}>
              {paidBeforeBilled && isPaid ? 'Save Anyway' : 'Save Details'}
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  )
}

function AddSessions(props: {
  batch: BillingBatch
  client: Client
  /** Set for a one-project batch: only that project's time is offered. */
  project: Project | undefined
  projects: readonly Project[]
  unbilledSessions: readonly Session[]
  overage: OverageContext
  zone: string
  now: number
  onAdd: (ids: string[], overageMonths: string[]) => void
  onCancel: () => void
}) {
  const candidates = batchCandidates(
    props.unbilledSessions,
    props.projects,
    props.client.id,
    { start: 0, end: Infinity },
    props.project?.id,
  )
  const own = new Set(
    props.projects
      .filter(
        (p) =>
          p.clientId === props.client.id &&
          (props.project === undefined || p.id === props.project.id),
      )
      .map((p) => p.id),
  )
  const months = props.overage.months.filter((m) => own.has(m.projectId))
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const projectById = new Map(props.projects.map((p) => [p.id, p]))
  function pick(id: string, on: boolean) {
    setPicked((prev) => {
      const next = new Set(prev)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  }
  const drag = useDragTick((id) => picked.has(id), pick)
  // Sessions an added month brings with it count too.
  const pickedCount =
    candidates.filter((s) => picked.has(s.id)).length +
    monthSessions(
      months.filter((m) => picked.has(m.key)),
      props.overage.sessions,
      props.projects,
      props.client.id,
    ).length
  if (candidates.length === 0 && months.length === 0) {
    return (
      <p className={formStyles.note}>
        No other unbilled time for {props.project?.name ?? props.client.name}.{' '}
        <Button size="sm" variant="ghost" onClick={props.onCancel}>
          OK
        </Button>
      </p>
    )
  }
  return (
    <>
      <ul
        className={styles.sessions}
        style={rowsStyle(candidates.length + months.length)}
        aria-label="Unbilled Sessions to Add"
      >
        {months.map((m) => (
          <OverageLine
            key={m.key}
            month={m}
            project={projectById.get(m.projectId)}
            zone={props.zone}
            now={props.now}
            onPointerEnter={() => drag.enter(m.key)}
            before={<SessionTick id={m.key} label="Add" checked={picked.has(m.key)} drag={drag} />}
          />
        ))}
        {candidates.map((s) => (
          <SessionLine
            key={s.id}
            session={s}
            project={projectById.get(s.projectId)}
            zone={props.zone}
            now={props.now}
            onPointerEnter={() => drag.enter(s.id)}
            before={<SessionTick id={s.id} label="Add" checked={picked.has(s.id)} drag={drag} />}
          />
        ))}
      </ul>
      <div className={formStyles.actions}>
        <Button size="sm" onClick={props.onCancel}>
          Cancel
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={picked.size === 0}
          onClick={() =>
            props.onAdd(
              candidates.filter((s) => picked.has(s.id)).map((s) => s.id),
              months.filter((m) => picked.has(m.key)).map((m) => m.key),
            )
          }
        >
          Add {pickedCount || ''} to Batch
        </Button>
      </div>
    </>
  )
}

/** A session list's smallest height: 3 rows, or all of them if fewer. */
function rowsStyle(count: number): CSSProperties | undefined {
  return count < 3 ? ({ '--rows': Math.max(count, 1) } as CSSProperties) : undefined
}

function capitalize(text: string): string {
  return text[0]!.toUpperCase() + text.slice(1)
}
