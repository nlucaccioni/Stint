// SPDX-License-Identifier: GPL-3.0-or-later
import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import {
  ALL_TIME_RANGE,
  hourlyBilling,
  NO_FILTER,
  resolveFilter,
  resolveRange,
  resolveTimeSelection,
  toTimeSelection,
  toLocalParts,
  type RangeSelection,
  type BillingFilter,
  type ScopeFilter,
  type Session,
  type SessionFilter,
  type TimeSelection,
} from '@stint/core'
import {
  BillingView,
  ClientsView,
  IconButton,
  IdleDialog,
  SessionDialog,
  SessionLog,
  SettingsView,
  TimerBar,
  TotalsView,
  useNow,
  WeekStartContext,
} from '@stint/ui'
import { Settings } from 'lucide-react'
import type { AppInfo, AppView } from '../../shared/api'
import { api, onEvent } from './api'
import { OverlayScrollbar } from './OverlayScrollbar'
import { ShortcutSettings } from './ShortcutSettings'
import { KeypadSettings } from './KeypadSettings'
import { SystemSettings } from './SystemSettings'
import { BackupSettings } from './BackupSettings'
import { TitleBar } from './TitleBar'
import { useBilling } from './useBilling'
import { useCatalog } from './useCatalog'
import { useCollapsedClients } from './useCollapsedClients'
import { useStoredFilter } from './useStoredFilter'
import { useIdle } from './useIdle'
import { usePreferences } from './usePreferences'
import { useSessions } from './useSessions'
import { useTimer } from './useTimer'
import styles from './App.module.css'

type Tab = AppView
/** Settings isn't a tab: it opens from the gear next to the timer. */
const TABS: { tab: Tab; label: string }[] = [
  { tab: 'projects', label: 'Projects' },
  { tab: 'time', label: 'Time' },
  { tab: 'totals', label: 'Totals' },
  { tab: 'billing', label: 'Billing' },
]
type Editing = { session?: Session } | null

export function App() {
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [tab, setTab] = useState<Tab>('projects')
  const catalog = useCatalog()
  const timer = useTimer()
  const prefs = usePreferences()
  const idle = useIdle()
  const billing = useBilling()
  const weekStartsOn = prefs.preferences.weekStartsOn

  // The Time tab's range and filters, kept until the app restarts. `now` refreshes
  // each minute so "this week" rolls over at the start of a new week.
  const now = useNow(true, 60_000)
  // The computer's time zone; days and weeks start at local midnight. Read on
  // every render (at least once a minute, with `now`), so changing it (or
  // travelling) needs no restart. It's a string, so an unchanged zone changes nothing.
  const zone = currentTimeZone()
  const [timeSelection, setTimeSelection] = useState<TimeSelection>({
    kind: 'period',
    period: 'week',
    offset: 0,
  })
  const [storedTimeFilter, setTimeFilter] = useState<SessionFilter>(NO_FILTER)
  const timeFilter = resolveFilter(storedTimeFilter, catalog.clients, catalog.projects)
  const timeRange = resolveTimeSelection(timeSelection, now, zone, weekStartsOn)
  /** "Show Time" shortcuts: the Time tab, filtered to a client or project. */
  function showTime(scope: ScopeFilter, selection: TimeSelection, billing: BillingFilter = 'all') {
    setTimeFilter({ scope, billing })
    setTimeSelection(selection)
    setTab('time')
  }
  const sessions = useSessions(timeRange)
  const [editing, setEditing] = useState<Editing>(null)
  // Add Time starts on the first active project the Time tab's filter shows; none
  // if it shows no active project.
  const timeScope = timeFilter.scope
  const addProjectId = catalog.projects.find(
    (p) =>
      !p.archived &&
      (timeScope.kind === 'all' ||
        (timeScope.kind === 'client' ? p.clientId : p.id) === timeScope.id),
  )?.id

  const [totalsSelection, setTotalsSelection] = useState<RangeSelection>({
    kind: 'preset',
    preset: 'thisWeek',
  })
  const totalsRange = resolveRange(totalsSelection, now, zone, weekStartsOn)
  const totalsSessions = useSessions(totalsRange)
  const [storedTotalsFilter, setTotalsFilter] = useStoredFilter('stint.totalsFilter')
  const totalsFilter = resolveFilter(storedTotalsFilter, catalog.clients, catalog.projects)
  const allSessions = useSessions(ALL_TIME_RANGE)
  const collapsedClients = useCollapsedClients()
  // Which time is billed by the hour: retainer overage depends on everything
  // worked earlier in the month, so it's worked out from all sessions, once.
  // The clock only matters for a running session on a fixed-fee project: then it
  // ticks every second, so its overage keeps up with the timer. Otherwise it's
  // left out and the result (and every view memoized on it) stays put.
  const runningFixed = catalog.projects.some(
    (p) => p.id === timer.running?.projectId && p.billingType === 'fixed',
  )
  const liveNow = useNow(runningFixed)
  // Without the running time: for Billing, which never counts it, so it doesn't
  // redo its figures every second.
  const settledHourly = useMemo(
    () =>
      hourlyBilling({
        projects: catalog.projects,
        budgets: catalog.budgets,
        sessions: allSessions,
        now: 0,
        zone,
      }),
    [catalog.projects, catalog.budgets, allSessions, zone],
  )
  const hourly = useMemo(
    () =>
      runningFixed
        ? hourlyBilling({
            projects: catalog.projects,
            budgets: catalog.budgets,
            sessions: allSessions,
            now: liveNow,
            zone,
          })
        : settledHourly,
    [runningFixed, settledHourly, catalog.projects, catalog.budgets, allSessions, liveNow, zone],
  )
  const { billingRoundingMinutes, billingRoundingMode, billingRoundingScope } = prefs.preferences
  const rounding = useMemo(
    () => ({
      minutes: billingRoundingMinutes,
      mode: billingRoundingMode,
      scope: billingRoundingScope,
    }),
    [billingRoundingMinutes, billingRoundingMode, billingRoundingScope],
  )

  useEffect(() => {
    void api.getAppInfo().then(setInfo)
    // The tray menu can ask for a particular tab (e.g. "Settings…").
    return onEvent('navigate', setTab)
  }, [])

  const runningProject = catalog.projects.find((p) => p.id === timer.running?.projectId) ?? null
  const runningClient = catalog.clients.find((c) => c.id === runningProject?.clientId) ?? null

  // The content starts below the floating chrome, whose height changes when the
  // timer wraps to its own row in a narrow window.
  const [chrome, setChrome] = useState<HTMLDivElement | null>(null)
  const [chromeHeight, setChromeHeight] = useState(0)
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!chrome) return
    const observer = new ResizeObserver(() => setChromeHeight(chrome.offsetHeight))
    observer.observe(chrome)
    return () => observer.disconnect()
  }, [chrome])

  return (
    // Every calendar starts its weeks on Settings' Week Starts On day.
    <WeekStartContext value={weekStartsOn}>
      <div
        className={styles.shell}
        style={{ '--chrome-height': `${chromeHeight}px` } as CSSProperties}
      >
        {/* Title bar and tabs float over the content, so cards (and their glow) show
          through as they scroll under. */}
        <div className={styles.chrome} ref={setChrome}>
          <TitleBar platform={info?.platform} version={info?.version} />
          <header className={styles.topbar}>
            <nav className={styles.tabs} aria-label="Views">
              {TABS.map((t) => (
                <button
                  key={t.tab}
                  type="button"
                  className={styles.tab}
                  aria-current={tab === t.tab ? 'page' : undefined}
                  onClick={() => setTab(t.tab)}
                >
                  {t.label}
                </button>
              ))}
            </nav>
            <div className={styles.topbarEnd}>
              <IconButton
                size="md"
                label="Settings"
                aria-current={tab === 'settings' ? 'page' : undefined}
                onClick={() => setTab('settings')}
              >
                <Settings aria-hidden />
              </IconButton>
              {catalog.loaded && (
                <TimerBar
                  running={timer.running}
                  project={runningProject}
                  client={runningClient}
                  onStop={timer.stop}
                  onStopAt={timer.stopAt}
                />
              )}
            </div>
          </header>
        </div>
        {/* The whole window scrolls under the title bar, tabs, and timer, which stay put. */}
        <OverlayScrollbar target={scroller} />
        <div className={styles.scroll} ref={setScroller}>
          <main className={styles.main}>
            {catalog.loadError && (
              <p role="alert" className={styles.error}>
                Couldn't load data: {catalog.loadError}
              </p>
            )}
            {catalog.loaded && prefs.loaded && (
              <>
                {tab === 'projects' && (
                  <ClientsView
                    clients={catalog.clients}
                    projects={catalog.projects}
                    sessions={allSessions}
                    budgets={catalog.budgets}
                    defaultCurrency={prefs.preferences.defaultCurrency}
                    runningProjectId={timer.running?.projectId ?? null}
                    favorites={prefs.preferences.favorites}
                    zone={zone}
                    collapsedClientIds={collapsedClients.collapsed}
                    onToggleCollapsed={collapsedClients.toggle}
                    onSearch={() => void api.showSwitcher()}
                    // macOS's own picker already magnifies and holds the click.
                    pickScreenColor={
                      info && info.platform !== 'darwin' ? () => api.pickScreenColor() : undefined
                    }
                    onToggleTimer={timer.toggle}
                    onCreateClient={catalog.createClient}
                    onUpdateClient={catalog.updateClient}
                    onCreateProject={catalog.createProject}
                    onUpdateProject={catalog.updateProject}
                    onDeleteClient={catalog.deleteClient}
                    onDeleteProject={catalog.deleteProject}
                    onMoveClient={catalog.moveClient}
                    onMoveProject={catalog.moveProject}
                    onRestartBudget={catalog.restartBudget}
                    onCountEarlierTime={catalog.countEarlierTime}
                    onShowTime={(scope) => showTime(scope, { kind: 'all' })}
                  />
                )}
                {tab === 'time' && (
                  <SessionLog
                    selection={timeSelection}
                    onSelectionChange={setTimeSelection}
                    range={timeRange}
                    filter={timeFilter}
                    onFilterChange={setTimeFilter}
                    sessions={sessions}
                    projects={catalog.projects}
                    clients={catalog.clients}
                    batches={billing.batches}
                    hourly={hourly}
                    zone={zone}
                    onAdd={() => setEditing({})}
                    onEdit={(session) => setEditing({ session })}
                    onUpdateMany={api.updateSessions}
                    onDeleteMany={api.deleteSessions}
                  />
                )}
                {tab === 'totals' && (
                  <TotalsView
                    selection={totalsSelection}
                    onSelectionChange={setTotalsSelection}
                    range={totalsRange}
                    sessions={totalsSessions}
                    projects={catalog.projects}
                    clients={catalog.clients}
                    hourly={hourly}
                    zone={zone}
                    onExport={() =>
                      api.exportCsv(
                        { start: totalsRange.start, end: totalsRange.end },
                        zone,
                        totalsFilter,
                      )
                    }
                    onShowExport={() => void api.showExportedFile()}
                    filter={totalsFilter}
                    onFilterChange={setTotalsFilter}
                    batches={billing.batches}
                    onShowTime={(scope) =>
                      showTime(scope, toTimeSelection(totalsSelection), totalsFilter.billing)
                    }
                  />
                )}
                {tab === 'billing' && (
                  <BillingView
                    clients={catalog.clients}
                    projects={catalog.projects}
                    batches={billing.batches}
                    unbilledSessions={billing.unbilledSessions}
                    billedSessions={billing.billedSessions}
                    allSessions={allSessions}
                    hourly={settledHourly}
                    rounding={rounding}
                    zone={zone}
                    onCreateBatch={api.createBatch}
                    onUpdateBatch={api.updateBatch}
                    onAddToBatch={api.addToBatch}
                    onUnlockSession={api.unlockSession}
                    onUnbillBatch={api.unbillBatch}
                  />
                )}
                {tab === 'settings' && info && (
                  <div className={styles.settings}>
                    <SettingsView
                      preferences={prefs.preferences}
                      projects={catalog.projects}
                      clients={catalog.clients}
                      onSave={prefs.update}
                    />
                    <ShortcutSettings platform={info.platform} />
                    <KeypadSettings />
                    <SystemSettings />
                    <BackupSettings />
                  </div>
                )}
              </>
            )}
          </main>
        </div>
        {editing && (
          <SessionDialog
            session={editing.session}
            projects={catalog.projects}
            clients={catalog.clients}
            zone={zone}
            defaultDate={toLocalParts(now, zone).date}
            defaultProjectId={addProjectId}
            checkOverlaps={api.findOverlaps}
            onCreate={api.createSession}
            onUpdate={api.updateSession}
            onSplit={api.splitSession}
            onDelete={api.deleteSession}
            onUnlock={api.unlockSession}
            batch={billing.batches.find((b) => b.id === editing.session?.billingBatchId) ?? null}
            batchSessions={billing.billedSessions.filter(
              (s) => s.billingBatchId === editing.session?.billingBatchId,
            )}
            hourly={hourly}
            onClose={() => setEditing(null)}
          />
        )}
        {idle.away && (
          <IdleDialog
            idleStartedAt={idle.away.idleStartedAt}
            returnedAt={idle.away.returnedAt}
            projectName={runningProject?.name ?? 'your project'}
            zone={zone}
            onChoose={idle.resolve}
          />
        )}
      </div>
    </WeekStartContext>
  )
}

function currentTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}
