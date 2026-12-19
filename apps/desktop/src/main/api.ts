// SPDX-License-Identifier: GPL-3.0-or-later
// Implementations of every StintApi method. Arguments arrive from the renderer,
// so they're treated as untrusted: zod checks their shape first, then core
// checks the business rules. These are plain functions (no Electron), so they can
// be tested directly against an in-memory database.
import { basename } from 'node:path'
import { z } from 'zod'
import {
  ALL_TIME_RANGE,
  ROUNDING_STEPS,
  addToBatch,
  assertBudgetHasRate,
  budgetAt,
  budgetChange,
  countEarlierTime,
  restartBudget,
  ALL_HOURLY,
  billedOverageEnd,
  projectBudgets,
  keyAtEnd,
  keyForMove,
  createBatch,
  editBatch,
  unbillBatch,
  unlockSession,
  clientPatch,
  createManualSession,
  currencyChange,
  deleteProjectSessions,
  projectSessionsToConvert,
  deleteSession,
  deleteSessions,
  filterSessions,
  moveSessions,
  setSessionsBillable,
  editSession,
  findOverlaps,
  newClient,
  newProject,
  projectPatch,
  resolveIdle,
  sessionsToCsv,
  splitSession,
  start,
  stop,
  stopAt,
  StintError,
  toLocalParts,
  validatePreferences,
  withoutFavorites,
  toggle,
  BILLING_FILTERS,
  type BillingBatch,
  type BudgetChange,
  type BudgetTerms,
  type ChangeContext,
  type Preferences,
  type Project,
  type SessionChange,
} from '@stint/core'
import type {
  AppInfo,
  ApiMethod,
  HotkeyState,
  IdleAway,
  LaunchAtLogin,
  LocalApiStatus,
  ScreenCapture,
  StintApi,
  TimerState,
} from '../shared/api'
import { hotkeyActions, type HotkeyAction } from '../shared/hotkeys'
import type { BackupService } from './backups'
import { transaction, type Db } from './db/connection'
import { overageNow } from './overage'
import { getBatch, insertBatch, listBatches, saveBatch } from './db/batches'
import { deleteProjectBudgets, insertBudget, listBudgets, updateBudget } from './db/budgets'
import { getClient, insertClient, listClients, updateClient } from './db/clients'
import { getPreferences, setPreferences } from './db/preferences'
import { getProject, insertProject, listProjects, updateProject } from './db/projects'
import {
  applySessionChanges,
  getRunningSession,
  getSession,
  listBatchSessions,
  listBilledSessions,
  listProjectSessions,
  listSessions,
  listUnbilledSessions,
  projectIdsWithTime,
  recentProjectIds,
} from './db/sessions'

export interface ApiDeps {
  db: Db
  deviceId: string
  appInfo: AppInfo
  /** Injectable clock for tests. */
  now?: () => number
  /** The computer's time zone (IANA name); injectable for tests. */
  timeZone?: () => string
  /** Called after any change to the running timer, so every window can update. */
  onTimerChanged?: (state: TimerState) => void
  /** Called after any session is added, edited, or deleted. */
  onSessionsChanged?: () => void
  onBatchesChanged?: () => void
  onPreferencesChanged?: (prefs: Preferences) => void
  /** Called after any client or project is added, edited, moved, or deleted. */
  onCatalogChanged?: () => void
  /**
   * Ask the user where to save a file (system dialog) and write it there.
   * Returns the chosen path, or null if they cancelled.
   */
  saveFile?: (suggestedName: string, contents: string) => Promise<string | null>
  /** Reveal a file in Finder / Explorer. */
  revealFile?: (path: string) => void
  /** The absence waiting for a decision, owned by the idle watcher in main. */
  pendingIdle?: { get: () => IdleAway | null; clear: () => void }
  /** Global shortcuts (see main/hotkeys.ts). */
  hotkeys?: {
    state: () => HotkeyState
    set: (action: HotkeyAction, accelerator: string | null) => HotkeyState
    reset: () => HotkeyState
    setPaused: (paused: boolean) => HotkeyState
  }
  /** Backing up and restoring the database (see main/backups.ts). */
  backups?: BackupService
  /** Start Stint when the user logs in (an OS setting for this machine). */
  loginItem?: { get: () => LaunchAtLogin; set: (enabled: boolean) => void }
  /** The Local API the Keypad plugin connects to (see main/local-api). */
  localApi?: {
    status: () => LocalApiStatus
    update: (edits: { enabled?: boolean; port?: number }) => Promise<LocalApiStatus>
    regenerateToken: () => LocalApiStatus
  }
  hideSwitcher?: () => void
  showSwitcher?: () => void
  /** The screen color picker overlays (see main/screen-picker.ts). */
  screenPicker?: {
    pick: () => Promise<string | null>
    capture: (displayId: number) => ScreenCapture | null
    finish: (hex: string | null) => void
  }
  /** The main window's own title bar (see renderer TitleBar.tsx). */
  titleBar?: {
    showMenu: (x: number, y: number) => void
    setColors: (background: string, symbols: string) => void
  }
}

/** Handlers that wait on something outside Stint (e.g. a save dialog). */
type AsyncMethod =
  'exportCsv' | 'pickScreenColor' | 'setLocalApi' | 'backUp' | 'chooseBackupToRestore'

/**
 * Each handler takes raw arguments and returns the value (or throws). Most are
 * synchronous, since SQLite calls are; the few that wait return a promise.
 */
export type ApiHandlers = {
  [K in ApiMethod]: (
    ...args: unknown[]
  ) => K extends AsyncMethod ? ReturnType<StintApi[K]> : Awaited<ReturnType<StintApi[K]>>
}

const id = z.string().min(1).max(100)
const name = z.string().max(1000)
const color = z.string().max(20)
const rate = z.number().nullable()
const budget = z
  .strictObject({
    capMinutes: z.number().nullable(),
    capCents: z.number().nullable(),
    period: z.enum(['total', 'week', 'month']),
    resetDay: z.number(),
    feeCents: z.number().nullable(),
    overage: z.enum(['none', 'hourly']),
  })
  .nullable()
const budgetRestart = z.strictObject({
  capMinutes: z.number().nullable(),
  capCents: z.number().nullable(),
  feeCents: z.number().nullable(),
})
const billingType = z.enum(['hourly', 'fixed'])

const clientInput = z.strictObject({ name, color, hourlyRateCents: rate, currency: z.string() })
const clientEdits = z.strictObject({
  name: name.optional(),
  color: color.optional(),
  hourlyRateCents: rate.optional(),
  currency: z.string().optional(),
  archived: z.boolean().optional(),
})
const projectInput = z.strictObject({
  clientId: id,
  name,
  hourlyRateCents: rate,
  billableByDefault: z.boolean(),
  billingType: billingType.optional(),
  budget: budget.optional(),
})
const time = z.number().int().nonnegative()
const note = z.string().max(10_000)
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
const preferenceEdits = z.strictObject({
  idleMinutes: z.number().optional(),
  nudgeHours: z.number().optional(),
  weekStartsOn: z.number().optional(),
  defaultCurrency: z.string().max(3).optional(),
  favorites: z.array(id.nullable()).max(20).optional(),
  billingRoundingMinutes: z.number().optional(),
  billingRoundingMode: z.enum(['up', 'nearest']).optional(),
  billingRoundingScope: z.enum(['project', 'day', 'session']).optional(),
})
const timeZone = z.string().refine(isTimeZone, 'Unknown time zone')
const reference = z.string().max(500)
/** Overage months to bill, as `projectId:monthStart` keys (OverageMonth.key). */
const monthKeys = z.array(z.string().max(100)).max(1_000)
const newBatch = z.strictObject({
  clientId: id,
  rangeStart: time,
  rangeEnd: time,
  sessionIds: z.array(id).max(10_000),
  overageMonths: monthKeys.optional(),
  reference,
  billedAt: time,
  note,
  // Changed for this batch in Create Batch; otherwise the default from Settings.
  rounding: z
    .strictObject({
      minutes: z
        .number()
        .refine((m) => (ROUNDING_STEPS as readonly number[]).includes(m), 'Unknown rounding'),
      mode: z.enum(['up', 'nearest']),
      scope: z.enum(['project', 'day', 'session']),
    })
    .optional(),
})
const batchEdits = z.strictObject({
  reference: reference.optional(),
  note: note.optional(),
  billedAt: time.optional(),
  paidAt: time.nullable().optional(),
})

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

const projectEdits = z.strictObject({
  name: name.optional(),
  hourlyRateCents: rate.optional(),
  billableByDefault: z.boolean().optional(),
  archived: z.boolean().optional(),
  billingType: billingType.optional(),
  budget: budget.optional(),
  countEarlierTime: z.boolean().optional(),
})

export function createApiHandlers(deps: ApiDeps): ApiHandlers {
  const { db } = deps
  // Only the file Stint itself just exported can be revealed, never a path from the UI.
  let lastExportPath: string | null = null
  let lastBackupPath: string | null = null
  const ctx = (): ChangeContext => ({ now: (deps.now ?? Date.now)(), deviceId: deps.deviceId })

  function existingBatch(batchId: string) {
    const batch = getBatch(db, batchId)
    if (!batch || batch.deletedAt !== null) throw new StintError('not-found', 'Batch not found.')
    return batch
  }

  function rounding() {
    const prefs = getPreferences(db)
    return {
      minutes: prefs.billingRoundingMinutes,
      mode: prefs.billingRoundingMode,
      scope: prefs.billingRoundingScope,
    }
  }

  function hotkeys() {
    if (!deps.hotkeys) throw new Error('Shortcuts are not available.')
    return deps.hotkeys
  }

  function backups() {
    if (!deps.backups) throw new Error('Backups are not available.')
    return deps.backups
  }

  function localApi() {
    if (!deps.localApi) throw new Error('The Local API is not available.')
    return deps.localApi
  }

  function savePreferences(values: Partial<Preferences>): Preferences {
    setPreferences(db, values, ctx())
    const prefs = getPreferences(db)
    deps.onPreferencesChanged?.(prefs)
    return prefs
  }

  /**
   * Deleted projects can't stay in favorite slots. Only saves: runs inside the
   * delete's transaction, so the caller announces the change once it's committed
   * (with `preferencesChanged`), never for a delete that's rolled back.
   * Returns whether anything changed.
   */
  function dropFavorites(projectIds: string[]): boolean {
    const { favorites } = getPreferences(db)
    const next = withoutFavorites(favorites, projectIds)
    if (next.every((id, i) => id === favorites[i])) return false
    setPreferences(db, { favorites: next }, ctx())
    return true
  }

  function preferencesChanged(): void {
    deps.onPreferencesChanged?.(getPreferences(db))
  }

  function stamp() {
    const { now, deviceId } = ctx()
    return { updatedAt: now, deviceId }
  }

  /** The computer's time zone, for budget periods. */
  function localZone(): string {
    return deps.timeZone?.() ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  }

  function timerState(): TimerState {
    return { running: getRunningSession(db) }
  }

  function saveBudgetChange(change: BudgetChange): void {
    if (change.kind === 'insert') insertBudget(db, change.budget)
    else updateBudget(db, change.id, change.patch)
  }

  /** Which time is billed by the hour (retainers bill only overage). */
  function hourlyNow(projects: Project[], now: number, zone: string) {
    return overageNow(db, projects, now, zone).hourly
  }

  /**
   * What a batch can take: unbilled sessions, plus the retainer sessions behind
   * finished months' overage (their Billable flag is ignored, so they aren't all
   * among the unbilled ones), and those months.
   */
  function batchChoices(projects: Project[]) {
    const overage = overageNow(db, projects, ctx().now, localZone())
    const sessions = new Map(listUnbilledSessions(db).map((s) => [s.id, s]))
    for (const s of overage.sessions) sessions.set(s.id, s)
    return { sessions: [...sessions.values()], overageMonths: overage.months() }
  }

  /**
   * Read the running timer, decide what changes (core), and save them, all inside
   * one transaction so nothing can change in between. Then tell listeners: every
   * change is a sessions change, and a timer change if the running session differs.
   */

  function changeSessions(
    decide: (running: TimerState['running']) => SessionChange[],
  ): SessionChange[] {
    let before: TimerState['running'] = null
    const changes = transaction(db, () => {
      before = getRunningSession(db)
      const changes = decide(before)
      applySessionChanges(db, changes)
      return changes
    })
    if (changes.length > 0) {
      deps.onSessionsChanged?.()
      const state = timerState()
      if (JSON.stringify(state.running) !== JSON.stringify(before)) deps.onTimerChanged?.(state)
    }
    return changes
  }

  function changeTimer(decide: (running: TimerState['running']) => SessionChange[]): TimerState {
    changeSessions(decide)
    return timerState()
  }

  function existingSession(sessionId: string) {
    const session = getSession(db, sessionId)
    if (!session || session.deletedAt !== null) {
      throw new StintError('not-found', 'Session not found.')
    }
    return session
  }

  /** Archived projects (or projects of archived clients) can't be started. */
  function assertStartable(project: Project): void {
    const client = existingClient(project.clientId)
    if (project.archived || client.archived) {
      throw new StintError('archived', 'Unarchive this project to track time on it.')
    }
  }

  function existingClient(clientId: string) {
    const client = getClient(db, clientId)
    if (!client || client.deletedAt !== null) throw new StintError('not-found', 'Client not found.')
    return client
  }

  function existingProject(projectId: string) {
    const project = getProject(db, projectId)
    if (!project || project.deletedAt !== null) {
      throw new StintError('not-found', 'Project not found.')
    }
    return project
  }

  return {
    getAppInfo: () => deps.appInfo,

    listClients: () => listClients(db),

    createClient: (...args) => {
      const [input] = z.tuple([clientInput]).parse(args)
      // New clients go at the end of the user's order.
      const client = newClient(input, ctx(), keyAtEnd(listClients(db)))
      insertClient(db, client)
      deps.onCatalogChanged?.()
      return client
    },

    moveClient: (...args) => {
      const [clientId, beforeId] = z.tuple([id, id.nullable()]).parse(args)
      existingClient(clientId)
      if (beforeId !== null) existingClient(beforeId)
      const sortKey = keyForMove(listClients(db), clientId, beforeId)
      updateClient(db, clientId, { sortKey, ...stamp() })
      deps.onCatalogChanged?.()
      return existingClient(clientId)
    },

    updateClient: (...args) => {
      const [clientId, edits] = z.tuple([id, clientEdits]).parse(args)
      const client = existingClient(clientId)
      transaction(db, () => {
        if (edits.currency !== undefined) {
          // Refused while the client has billed time; otherwise its projects'
          // rates and money budgets are carried over to the new currency.
          const projects = listProjects(db).filter((p) => p.clientId === clientId)
          const sessions = listProjectSessions(
            db,
            projects.map((p) => p.id),
          )
          const changes = currencyChange(
            client,
            edits.currency,
            projects,
            listBudgets(db),
            sessions,
            ctx(),
          )
          for (const { id: projectId, patch } of changes.projects) {
            updateProject(db, projectId, patch)
          }
          for (const { id: budgetId, patch } of changes.budgets) updateBudget(db, budgetId, patch)
        }
        updateClient(db, clientId, clientPatch(edits, ctx()))
      })
      deps.onCatalogChanged?.()
      return existingClient(clientId)
    },

    listProjects: () => listProjects(db),

    createProject: (...args) => {
      const [input] = z.tuple([projectInput]).parse(args)
      const client = existingClient(input.clientId)
      const siblings = listProjects(db).filter((p) => p.clientId === client.id)
      const { project, budget } = newProject(input, ctx(), keyAtEnd(siblings))
      if (budget) assertBudgetHasRate(budget, project, client)
      transaction(db, () => {
        insertProject(db, project)
        if (budget) insertBudget(db, budget)
      })
      deps.onCatalogChanged?.()
      return project
    },

    listBudgets: () => listBudgets(db),

    restartBudget: (...args) => {
      const [projectId, changes] = z.tuple([id, budgetRestart]).parse(args)
      const project = existingProject(projectId)
      const c = ctx()
      const record = restartBudget(
        {
          projectId,
          billingType: project.billingType,
          current: budgetAt(listBudgets(db), projectId, c.now),
          changes,
        },
        c,
      )
      assertBudgetHasRate(record, project, existingClient(project.clientId))
      insertBudget(db, record)
      deps.onCatalogChanged?.()
      return record
    },

    countEarlierTime: (...args) => {
      const [projectId] = z.tuple([id]).parse(args)
      const project = existingProject(projectId)
      const changes = countEarlierTime(
        projectBudgets(listBudgets(db), projectId),
        project.billingType,
        ctx(),
      )
      transaction(db, () => changes.forEach(saveBudgetChange))
      deps.onCatalogChanged?.()
    },

    /** Reorders a project among its own client's projects. */
    moveProject: (...args) => {
      const [projectId, beforeId] = z.tuple([id, id.nullable()]).parse(args)
      const project = existingProject(projectId)
      const siblings = listProjects(db).filter((p) => p.clientId === project.clientId)
      if (beforeId !== null && !siblings.some((p) => p.id === beforeId)) {
        throw new StintError('not-found', "That project isn't under the same client.")
      }
      const sortKey = keyForMove(siblings, projectId, beforeId)
      updateProject(db, projectId, { sortKey, ...stamp() })
      deps.onCatalogChanged?.()
      return existingProject(projectId)
    },

    updateProject: (...args) => {
      const [projectId, edits, moveTime] = z
        .tuple([id, projectEdits, z.boolean().optional()])
        .parse(args)
      const project = existingProject(projectId)
      const patch = projectPatch(edits, ctx())
      const next = { ...project, ...patch }
      const current = budgetAt(listBudgets(db), projectId, ctx().now)
      const change = budgetChange(
        {
          projectId,
          billingType: next.billingType,
          billingTypeChanged: next.billingType !== project.billingType,
          countEarlierTime: edits.countEarlierTime,
          current,
          terms: edits.budget,
          zone: localZone(),
          billedUntil: billedOverageEnd(
            projectBudgets(listBudgets(db), projectId),
            listProjectSessions(db, [projectId]),
            localZone(),
          ),
        },
        ctx(),
      )
      // Only checked when the budget changes: a rate removed later just shows "No rate".
      if (change) {
        const terms: BudgetTerms =
          change.kind === 'insert' ? change.budget : { ...current!, ...change.patch }
        assertBudgetHasRate(terms, next, existingClient(project.clientId))
      }
      const save = () => {
        updateProject(db, projectId, patch)
        if (change) saveBudgetChange(change)
      }
      const billable = edits.billableByDefault
      if (moveTime && billable !== undefined && billable !== project.billableByDefault) {
        // The user chose to bring the project's unbilled time along (SPEC.md §4).
        changeSessions(() => {
          save()
          const toConvert = projectSessionsToConvert(
            listProjectSessions(db, [projectId]),
            projectId,
            billable,
          )
          return setSessionsBillable(toConvert, billable, ctx())
        })
      } else {
        transaction(db, save)
      }
      deps.onCatalogChanged?.()
      return existingProject(projectId)
    },

    listProjectIdsWithTime: () => projectIdsWithTime(db),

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

    getPreferences: () => getPreferences(db),

    updatePreferences: (...args) => {
      const [edits] = z.tuple([preferenceEdits]).parse(args)
      const valid = validatePreferences(edits as Partial<Preferences>)
      for (const projectId of valid.favorites ?? []) if (projectId) existingProject(projectId)
      return savePreferences(valid)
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

    getHotkeys: () => hotkeys().state(),

    setHotkey: (...args) => {
      const [action, accelerator] = z
        .tuple([z.enum(hotkeyActions), z.string().min(1).max(100).nullable()])
        .parse(args)
      return hotkeys().set(action, accelerator)
    },

    resetHotkeys: () => hotkeys().reset(),

    pauseHotkeys: (...args) => {
      const [paused] = z.tuple([z.boolean()]).parse(args)
      return hotkeys().setPaused(paused)
    },

    backUp: async (...args) => {
      z.tuple([]).parse(args)
      const path = await backups().backUp()
      if (path === null) return null
      lastBackupPath = path
      return basename(path)
    },

    showBackupFile: (...args) => {
      z.tuple([]).parse(args)
      if (lastBackupPath) deps.revealFile?.(lastBackupPath)
    },

    showAutomaticBackups: (...args) => {
      z.tuple([]).parse(args)
      backups().showFolder()
    },

    chooseBackupToRestore: async (...args) => {
      z.tuple([]).parse(args)
      return backups().choose()
    },

    restoreBackup: (...args) => {
      z.tuple([]).parse(args)
      backups().restore()
    },

    cancelRestore: (...args) => {
      z.tuple([]).parse(args)
      backups().cancel()
    },

    getLaunchAtLogin: () => deps.loginItem?.get() ?? { enabled: false, available: false },

    setLaunchAtLogin: (...args) => {
      const [enabled] = z.tuple([z.boolean()]).parse(args)
      const item = deps.loginItem
      if (!item || !item.get().available) {
        throw new StintError(
          'not-available',
          'Launch at login is only available in the installed app.',
        )
      }
      item.set(enabled)
      return item.get()
    },

    getLocalApi: () => localApi().status(),

    setLocalApi: (...args) => {
      const [edits] = z
        .tuple([z.strictObject({ enabled: z.boolean().optional(), port: z.number().optional() })])
        .parse(args)
      return localApi().update(edits)
    },

    regenerateLocalApiToken: (...args) => {
      z.tuple([]).parse(args)
      return localApi().regenerateToken()
    },

    listRecentProjectIds: (...args) => {
      const [limit] = z.tuple([z.number().int().min(1).max(50)]).parse(args)
      return recentProjectIds(db, limit)
    },

    hideSwitcher: () => deps.hideSwitcher?.(),
    showSwitcher: () => deps.showSwitcher?.(),

    pickScreenColor: async (...args) => {
      z.tuple([]).parse(args)
      return deps.screenPicker ? deps.screenPicker.pick() : null
    },

    getScreenCapture: (...args) => {
      const [displayId] = z.tuple([z.number().int()]).parse(args)
      return deps.screenPicker?.capture(displayId) ?? null
    },

    finishScreenColorPick: (...args) => {
      const [hex] = z
        .tuple([
          z
            .string()
            .regex(/^#[0-9a-f]{6}$/i)
            .nullable(),
        ])
        .parse(args)
      deps.screenPicker?.finish(hex === null ? null : hex.toLowerCase())
    },

    showAppMenu: (...args) => {
      const [x, y] = z.tuple([z.number().int().min(0), z.number().int().min(0)]).parse(args)
      deps.titleBar?.showMenu(x, y)
    },

    setTitleBarColors: (...args) => {
      const color = z.string().trim().min(1).max(64)
      const [background, symbols] = z.tuple([color, color]).parse(args)
      deps.titleBar?.setColors(background, symbols)
    },

    listBatches: () => listBatches(db),

    listBatchSessions: (...args) => {
      const [batchId] = z.tuple([id]).parse(args)
      return listBatchSessions(db, batchId)
    },

    listUnbilledSessions: () => listUnbilledSessions(db),

    listBilledSessions: () => listBilledSessions(db),

    createBatch: (...args) => {
      const [input] = z.tuple([newBatch]).parse(args)
      const client = existingClient(input.clientId)
      const projects = listProjects(db)
      let created: BillingBatch | null = null
      // Saving the batch and locking its sessions happen in one transaction.
      changeSessions(() => {
        const result = createBatch(
          {
            clientId: input.clientId,
            range: { start: input.rangeStart, end: input.rangeEnd },
            sessionIds: input.sessionIds,
            overageMonths: input.overageMonths,
            reference: input.reference,
            billedAt: input.billedAt,
            note: input.note,
            timeZone: localZone(),
          },
          {
            ...batchChoices(projects),
            projects,
            client,
            rounding: input.rounding ?? rounding(),
          },
          ctx(),
        )
        insertBatch(db, result.batch)
        created = result.batch
        return result.sessions
      })
      deps.onBatchesChanged?.()
      return created!
    },

    updateBatch: (...args) => {
      const [batchId, edits] = z.tuple([id, batchEdits]).parse(args)
      const batch = editBatch(existingBatch(batchId), edits, ctx())
      saveBatch(db, batch)
      deps.onBatchesChanged?.()
      return batch
    },

    addToBatch: (...args) => {
      const [batchId, sessionIds, overageMonths] = z
        .tuple([id, z.array(id).max(10_000), monthKeys.optional()])
        .parse(args)
      const batch = existingBatch(batchId)
      const client = existingClient(batch.clientId)
      const projects = listProjects(db)
      changeSessions(() =>
        addToBatch(
          batch,
          { sessionIds, overageMonths },
          {
            ...batchChoices(projects),
            projects,
            client,
          },
          ctx(),
        ),
      )
      deps.onBatchesChanged?.()
      return existingBatch(batchId)
    },

    unlockSession: (...args) => {
      const [sessionId] = z.tuple([id]).parse(args)
      const session = existingSession(sessionId)
      changeSessions(() => {
        if (!session.billedOverage) return unlockSession(session, [session], ALL_HOURLY, ctx())
        // A month's overage unlocks as a whole (and not while a later batch bills
        // it too), so the project's sessions are placed in their months.
        const overage = overageNow(db, listProjects(db), ctx().now, localZone())
        return unlockSession(session, overage.sessions, overage.hourly, ctx())
      })
      deps.onBatchesChanged?.()
      return existingSession(sessionId)
    },

    unbillBatch: (...args) => {
      const [batchId] = z.tuple([id]).parse(args)
      const batch = existingBatch(batchId)
      changeSessions(() => {
        const sessions = listBatchSessions(db, batchId)
        // Billed overage can't leave while a later batch bills the same month.
        const overage = sessions.some((s) => s.billedOverage)
          ? overageNow(db, listProjects(db), ctx().now, localZone())
          : undefined
        const result = unbillBatch(batch, sessions, ctx(), overage)
        saveBatch(db, result.batch)
        return result.sessions
      })
      deps.onBatchesChanged?.()
    },

    showExportedFile: (...args) => {
      z.tuple([]).parse(args)
      if (lastExportPath) deps.revealFile?.(lastExportPath)
    },

    // Deleting takes the project's sessions with it (soft delete), so no time is
    // left pointing at a missing project. Billed time blocks it: archive instead.
    deleteProject: (...args) => {
      const [projectId] = z.tuple([id]).parse(args)
      existingProject(projectId)
      let favoritesChanged = false
      changeSessions(() => {
        const changes = deleteProjectSessions(
          listProjectSessions(db, [projectId]),
          new Set([projectId]),
          'project',
          ctx(),
        )
        updateProject(db, projectId, { deletedAt: ctx().now, ...stamp() })
        deleteProjectBudgets(db, [projectId], stamp())
        favoritesChanged = dropFavorites([projectId])
        return changes
      })
      if (favoritesChanged) preferencesChanged()
      deps.onCatalogChanged?.()
    },

    /** Also deletes the client's projects and their sessions. */
    deleteClient: (...args) => {
      const [clientId] = z.tuple([id]).parse(args)
      existingClient(clientId)
      let favoritesChanged = false
      changeSessions(() => {
        const projectIds = listProjects(db)
          .filter((p) => p.clientId === clientId)
          .map((p) => p.id)
        const changes = deleteProjectSessions(
          listProjectSessions(db, projectIds),
          new Set(projectIds),
          'client',
          ctx(),
        )
        const now = ctx().now
        for (const p of projectIds) updateProject(db, p, { deletedAt: now, ...stamp() })
        deleteProjectBudgets(db, projectIds, stamp())
        updateClient(db, clientId, { deletedAt: now, ...stamp() })
        favoritesChanged = dropFavorites(projectIds)
        return changes
      })
      if (favoritesChanged) preferencesChanged()
      deps.onCatalogChanged?.()
    },
  }
}
