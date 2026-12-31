// SPDX-License-Identifier: GPL-3.0-or-later
// The timer, idle time, sessions, and exporting them.
import { z } from 'zod'
import {
  ALL_TIME_RANGE,
  createManualSession,
  deleteSession,
  deleteSessions,
  filterSessions,
  moveSessions,
  setSessionsBillable,
  editSession,
  findOverlaps,
  resolveIdle,
  sessionsToCsv,
  splitSession,
  start,
  stop,
  stopAt,
  toLocalParts,
  toggle,
  BILLING_FILTERS,
  type Project,
} from '@stint/core'
import { overageNow } from '../overage'
import { listBatches } from '../db/batches'
import { listClients } from '../db/clients'
import { listProjects } from '../db/projects'
import { listSessions, recentProjectIds } from '../db/sessions'
import type { ApiContext, ApiHandlers } from './context'
import { id, time, note } from './schemas'

const sessionInput = z.strictObject({
  projectId: id,
  startedAt: time,
  endedAt: time,
  note,
  billable: z.boolean(),
})
const sessionFilter = z.strictObject({
  scope: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('all') }),
    z.strictObject({ kind: z.literal('client'), id }),
    z.strictObject({ kind: z.literal('project'), id }),
  ]),
  billing: z.enum(BILLING_FILTERS),
})
const sessionIdList = z.array(id).min(1).max(10_000)
const bulkEdits = z.strictObject({ billable: z.boolean().optional(), projectId: id.optional() })
const sessionEdits = z.strictObject({
  projectId: id.optional(),
  startedAt: time.optional(),
  endedAt: time.optional(),
  note: note.optional(),
  billable: z.boolean().optional(),
})
const overlapQuery = z.strictObject({
  id: id.optional(),
  startedAt: time,
  endedAt: time.nullable(),
})
const timeRange = z.strictObject({ start: time, end: time })
const timeZone = z.string().refine(isTimeZone, 'Unknown time zone')
/** "stint-2026-03-10.csv", "stint-2026-03-01-to-2026-03-31.csv", or "stint-all-time.csv". */
function exportFileName(range: { start: number; end: number }, zone: string): string {
  if (range.start <= ALL_TIME_RANGE.start && range.end >= ALL_TIME_RANGE.end) {
    return 'stint-all-time.csv'
  }
  const first = toLocalParts(range.start, zone).date
  const last = toLocalParts(Math.min(range.end, ALL_TIME_RANGE.end) - 1, zone).date
  return first === last ? `stint-${first}.csv` : `stint-${first}-to-${last}.csv`
}
function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone })
    return true
  } catch {
    return false
  }
}

export function timeHandlers(context: ApiContext) {
  const {
    db,
    deps,
    ctx,
    existingProject,
    existingSession,
    assertStartable,
    timerState,
    changeSessions,
    changeTimer,
  } = context
  // Only the file Stint itself just exported can be revealed, never a path from the UI.
  let lastExportPath: string | null = null

  /** Which time is billed by the hour (retainers bill only overage). */
  function hourlyNow(projects: Project[], now: number, zone: string) {
    return overageNow(db, projects, now, zone).hourly
  }

  return {
    getTimerState: () => timerState(),

    toggleTimer: (...args) => {
      const [projectId] = z.tuple([id]).parse(args)
      const project = existingProject(projectId)
      return changeTimer((running) => {
        // Stopping is always allowed, even if the project was archived while running.
        if (running?.projectId !== project.id) assertStartable(project)
        return toggle(running, project, ctx())
      })
    },

    startTimer: (...args) => {
      const [projectId] = z.tuple([id]).parse(args)
      const project = existingProject(projectId)
      return changeTimer((running) => {
        if (running?.projectId !== project.id) assertStartable(project)
        return start(running, project, ctx())
      })
    },

    stopTimer: (...args) => {
      z.tuple([]).parse(args)
      return changeTimer((running) => stop(running, ctx()))
    },

    stopTimerAt: (...args) => {
      const [at] = z.tuple([z.number().int()]).parse(args)
      return changeTimer((running) => stopAt(running, at, ctx()))
    },

    getPendingIdle: () => deps.pendingIdle?.get() ?? null,

    resolveIdle: (...args) => {
      const [choice] = z.tuple([z.enum(['keep', 'discard', 'discard-continue'])]).parse(args)
      const pending = deps.pendingIdle?.get() ?? null
      deps.pendingIdle?.clear()
      if (!pending) return timerState()
      return changeTimer((running) =>
        // Only apply to the session that was running when the user went away.
        running?.id === pending.sessionId
          ? resolveIdle(running, pending.idleStartedAt, choice, ctx())
          : [],
      )
    },

    listRecentProjectIds: (...args) => {
      const [limit] = z.tuple([z.number().int().min(1).max(50)]).parse(args)
      return recentProjectIds(db, limit)
    },

    listSessions: (...args) => {
      const [range] = z.tuple([timeRange]).parse(args)
      return listSessions(db, range)
    },

    findOverlaps: (...args) => {
      const [query] = z.tuple([overlapQuery]).parse(args)
      const now = ctx().now
      const nearby = listSessions(db, { start: query.startedAt, end: query.endedAt ?? now })
      return findOverlaps(query, nearby, now)
    },

    createSession: (...args) => {
      const [input] = z.tuple([sessionInput]).parse(args)
      assertStartable(existingProject(input.projectId))
      const change = createManualSession(input, ctx())
      changeSessions(() => [change])
      return existingSession(change.kind === 'insert' ? change.session.id : change.id)
    },

    updateSession: (...args) => {
      const [sessionId, edits] = z.tuple([id, sessionEdits]).parse(args)
      const session = existingSession(sessionId)
      // Moving time onto an archived project isn't allowed (same rule as starting one).
      if (edits.projectId !== undefined && edits.projectId !== session.projectId) {
        assertStartable(existingProject(edits.projectId))
      }
      changeSessions(() => [editSession(existingSession(sessionId), edits, ctx())])
      return existingSession(sessionId)
    },

    splitSession: (...args) => {
      const [sessionId, at] = z.tuple([id, time]).parse(args)
      changeSessions(() => splitSession(existingSession(sessionId), at, ctx()))
    },

    deleteSession: (...args) => {
      const [sessionId] = z.tuple([id]).parse(args)
      changeSessions(() => [deleteSession(existingSession(sessionId), ctx())])
    },

    updateSessions: (...args) => {
      const [sessionIds, edits] = z.tuple([sessionIdList, bulkEdits]).parse(args)
      if (edits.projectId !== undefined) assertStartable(existingProject(edits.projectId))
      changeSessions(() => {
        const sessions = sessionIds.map(existingSession)
        const c = ctx()
        return [
          ...(edits.billable !== undefined ? setSessionsBillable(sessions, edits.billable, c) : []),
          ...(edits.projectId !== undefined ? moveSessions(sessions, edits.projectId, c) : []),
        ]
      })
    },

    deleteSessions: (...args) => {
      const [sessionIds] = z.tuple([sessionIdList]).parse(args)
      changeSessions(() => deleteSessions(sessionIds.map(existingSession), ctx()))
    },

    exportCsv: async (...args) => {
      const [range, zone, filter] = z
        .tuple([timeRange, timeZone, sessionFilter.optional()])
        .parse(args)
      if (!deps.saveFile) throw new Error('Saving files is not available.')
      const projects = listProjects(db)
      const batches = listBatches(db)
      const now = ctx().now
      const hourly = hourlyNow(projects, now, zone)
      // Same filters as on screen (Totals), so the file matches what's shown.
      const sessions = filter
        ? filterSessions(
            listSessions(db, range),
            filter,
            projects,
            new Map(batches.map((b) => [b.id, b])),
            hourly,
          )
        : listSessions(db, range)
      const csv = sessionsToCsv({
        sessions,
        projects,
        clients: listClients(db),
        batches,
        zone,
        now,
        hourly,
      })
      const name = exportFileName(range, zone)
      // The BOM tells Excel the file is UTF-8, so names like "Café" and "€" show correctly.
      const path = await deps.saveFile(name, '\uFEFF' + csv)
      if (path === null) return { saved: false, count: 0 }
      lastExportPath = path
      return { saved: true, count: sessions.length }
    },

    showExportedFile: (...args) => {
      z.tuple([]).parse(args)
      if (lastExportPath) deps.revealFile?.(lastExportPath)
    },
  } satisfies Partial<ApiHandlers>
}
