// SPDX-License-Identifier: GPL-3.0-or-later
// What the API handlers are given (ApiDeps) and share (ApiContext).
import {
  canTakeTime,
  StintError,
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
} from '../../shared/api'
import type { HotkeyAction } from '../../shared/hotkeys'
import { currentTimeZone } from '../../shared/time-zone'
import type { BackupService } from '../backups'
import { transaction, type Db } from '../db/connection'
import { getBatch } from '../db/batches'
import { getClient } from '../db/clients'
import { getProject } from '../db/projects'
import { applySessionChanges, getRunningSession, getSession } from '../db/sessions'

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

/** What every group of handlers shares: the database, and looking records up in it. */
export function createContext(deps: ApiDeps) {
  const { db } = deps
  const ctx = (): ChangeContext => ({ now: (deps.now ?? Date.now)(), deviceId: deps.deviceId })

  /** The computer's time zone, for budget periods. */
  function localZone(): string {
    return (deps.timeZone ?? currentTimeZone)()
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

  function existingSession(sessionId: string) {
    const session = getSession(db, sessionId)
    if (!session || session.deletedAt !== null) {
      throw new StintError('not-found', 'Session not found.')
    }
    return session
  }

  function existingBatch(batchId: string) {
    const batch = getBatch(db, batchId)
    if (!batch || batch.deletedAt !== null) throw new StintError('not-found', 'Batch not found.')
    return batch
  }

  /** Archived projects (or projects of archived clients) can't be started. */
  function assertStartable(project: Project): void {
    if (!canTakeTime(project, existingClient(project.clientId))) {
      throw new StintError('archived', 'Unarchive this project to track time on it.')
    }
  }

  function timerState(): TimerState {
    return { running: getRunningSession(db) }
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

  return {
    db,
    deps,
    ctx,
    localZone,
    existingClient,
    existingProject,
    existingSession,
    existingBatch,
    assertStartable,
    timerState,
    changeSessions,
    changeTimer,
  }
}

export type ApiContext = ReturnType<typeof createContext>
