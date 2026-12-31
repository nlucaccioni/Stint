# Stint — Product & Technical Spec

Stint is a local-first desktop time tracker for freelance work. It tracks time per client and per project, shows per-session readouts and totals, tracks what has been billed and paid, and can be controlled from global keyboard shortcuts and a Logitech MX Keypad.

Owner: Nicholas (designer; strong in HTML/CSS/JS/React, new to C#).

---

## 1. Goals

- Start, stop, and switch timers per client/project with as little friction as possible.
- Readout for each session, plus totals by project, client, and date range.
- Edit recorded time (fix forgotten timers, move/split sessions, add manual entries).
- Track billing status of time: unbilled → billed → paid, via "billing batches."
- Control from global hotkeys and an MX Keypad plugin with live timer display on the keys.
- Work fully offline on desktop. Later: accounts + sync, and a mobile/web PWA.
- Runs on both macOS and Windows (the owner works on both).

## 2. Non-goals (for now)

- Generating invoices. Invoices are sent through several external tools or as PDFs; Stint only records that time was billed and whether it was paid.
- Native mobile apps. Mobile will be a PWA.
- Team/multi-user features.
- Mac App Store / Microsoft Store distribution (GPL and store terms conflict; see §12).

---

## 3. Platforms & stack

| Area              | Choice                                                                      |
| ----------------- | --------------------------------------------------------------------------- |
| Desktop app       | Electron (macOS + Windows), TypeScript                                      |
| UI                | React, shared between desktop and future web app                            |
| Local storage     | SQLite in the Electron main process                                         |
| Keypad plugin     | C# via Logi Actions SDK (Logi Plugin Service, installed with Logi Options+) |
| Future web/mobile | PWA using the same shared React UI                                          |
| Future sync       | Backend TBD (hosted Postgres + auth, or a local-first sync engine)          |

Tooling:

| Concern         | Choice                                                                  |
| --------------- | ----------------------------------------------------------------------- |
| Package manager | pnpm workspaces                                                         |
| Build           | electron-vite                                                           |
| Database        | Built-in `node:sqlite` (no native module), hand-written SQL migrations  |
| IPC validation  | zod (main process validates every renderer request)                     |
| Dates           | date-fns + @date-fns/tz                                                 |
| IDs             | `uuid` v7                                                               |
| Styling         | CSS Modules + CSS variables (design tokens in `packages/ui`)            |
| Tests           | Vitest                                                                  |
| Packaging       | electron-builder (DMG per arch on macOS, NSIS on Windows)               |
| Updates         | electron-updater on Windows; update-available prompt on macOS (see §11) |
| CI / releases   | GitHub Actions on hosted macOS + Windows runners                        |
| License check   | `pnpm licenses list` + allowlist script in CI                           |

### Repository layout (monorepo)

```
stint/
  .github/workflows/  # ci.yml (typecheck, lint, test, license check), release.yml (tag → installers)
  packages/
    core/        # TS: types, data model, totals, billing logic, time math. No UI, no Electron, no DB.
    ui/          # React components + design tokens, shared by desktop and web
  apps/
    desktop/     # Electron: main process (DB, tray, hotkeys, local API), preload, renderer
    web/         # PWA (later phase)
  plugins/
    logi-keypad/ # C# Logi Actions SDK plugin (later phase, MIT — see §12)
  docs/
    protocol.md  # Local API message format (source of truth for app <-> plugin)
```

Most logic belongs in `packages/core` so desktop, web, and sync all share it. The timer's state transitions (start/stop/switch/toggle/stop-at) are pure functions in core that return a list of changes; the main process applies them in a single DB transaction.

---

## 4. Architecture

The desktop app is the single source of truth. Everything else is a remote control.

- **Timer engine** lives in the Electron main process and owns all state.
- **Renderer (React UI)** talks to the main process only through a small, explicit preload bridge. It computes live elapsed time from `startedAt` itself; the main process pushes state only on change.
- **Global hotkeys** and the **tray/menu bar** call the engine directly.
- **Local API**: a WebSocket server on `127.0.0.1` that the Keypad plugin (and future integrations) connect to. It accepts commands and pushes state updates.
- **SQLite** stores everything. Totals are always computed from sessions, never stored.

If the Keypad plugin or Logi Options+ is not running, nothing is lost; the plugin is stateless.

### Electron security baseline

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true` for renderer windows.
- Expose only named, typed functions through the preload bridge (no generic IPC passthrough). Validate every payload in the main process.
- Content Security Policy on renderer pages.
- Local API binds to `127.0.0.1` only and requires a token (see §8).

---

## 5. Data model

All synced records are designed for future sync from day one.

**Sync-ready rules (every synced table):**

- `id`: UUIDv7 generated on the device. No autoincrement IDs.
- `createdAt`, `updatedAt`: UTC.
- `deviceId`: which device last modified the record. Generated once on first launch and stored in device-local settings.
- `deletedAt`: soft delete. Never hard-delete synced records.

**Storage conventions:**

- Timestamps are stored as integer UTC epoch milliseconds. Format to local time only in the UI.
- Money is stored as integer minor units (cents), never floats. Field names end in `Cents`.
- Currency is an ISO 4217 code.

### Client

- `id`, `name`, `color`, `hourlyRateCents` (nullable), `currency` (defaults to the default-currency setting), `archived`, sync fields.
- The client's color identifies it everywhere: its card, its projects, the running timer, totals.
- Client colors are always at full brightness (HSV value 100), so their glows show; the picker sets only hue and saturation, and typed or picked colors are brightened to match. A color saved before this is brightened the next time the client is edited.
- `sortKey`: the client's place in the user's order (see Ordering below).

### Project

- `id`, `clientId`, `name`, `billingType`, `hourlyRateCents` (nullable; overrides client rate), `billableByDefault` (default true), `archived`, sync fields.
- `billingType`: `hourly` (default; time × rate) | `fixed` (a set fee, invoiced outside Stint; see Fixed-fee projects in §6). The fee lives on the project's Budget record (below).
- Changing a project's Billable setting asks whether to change its existing unbilled time too (the running session included), when there is any: all of it or none. Billed sessions are read-only and never change.
- `sortKey`: the project's place among its client's projects (see Ordering below).
- Projects have no color of their own; they always use their client's color. (The original schema has a `color` column on projects; it is no longer read or written.)
- The original schema has budget columns on projects (`budgetMinutes`, `budgetCents`, `budgetPeriod`, `budgetResetDay`). A migration copies each project's budget into a Budget record starting at 0 (all time); after that the columns are no longer read or written.

### Budget

A project's budget and fee terms, kept as a history: each record applies from its `startsAt` until the next record's. The project's current budget is its latest record with `startsAt` ≤ now. No records = no budget and no fee. See §6.

- `id`, `projectId`, `startsAt`, `capMinutes` or `capCents` (nullable; at most one is set; both null = no cap), `period`, `resetDay`, `feeCents` (nullable), `overage`, sync fields.
- `period`: `total` (one cap for the whole stretch) | `week` | `month` (rolling, resets each period).
- `resetDay`: when a rolling budget resets. `month`: day of the month, 1–28 (default 1). `week`: ISO weekday, 1 = Monday … 7 = Sunday (defaults to the week-start preference when the budget is created).
- `feeCents`: fixed-fee projects only (required there, > 0); null on hourly projects. Uses the client's currency. With `period` `total` it's a one-off fee; with `month` it's a monthly retainer. Fixed-fee budgets use only `total` or `month`.
- `capCents` is for hourly projects only; fixed-fee projects cap hours.
- `overage`: `none` (default) | `hourly`. Only on a fixed-fee `month` budget with `capMinutes`.

### Session

- `id`, `projectId`, `startedAt`, `endedAt` (null = currently running), `note`, `billable` (defaults from the project's `billableByDefault`), `billingBatchId` (nullable), `source` (`timer` | `manual` | `split`), sync fields.
- Duration is derived: `endedAt - startedAt` (or `now - startedAt` if running).
- A unique partial index guarantees at most one running session: unique on a constant where `endedAt IS NULL AND deletedAt IS NULL`.
- Phase 3 adds `billedRateCents` (nullable): the effective rate recorded when the session joins a billing batch. This is input data, not a stored total — it keeps past invoices from changing when a rate changes later.
- `billedOverage` (boolean, default false): set when the session joins a batch as part of a retainer month's overage (§6 "Overage in Billing"), so the batch counts only its overage time. Cleared when it leaves the batch.

### BillingBatch

- `id`, `clientId`, `rangeStart`, `rangeEnd`, `reference` (free text: invoice number, tool name, "PDF", etc.), `billedAt`, `paidAt` (nullable), `note`, sync fields.
- Status is derived: `paidAt` set → paid; otherwise → billed.

### Settings

Settings are split by whether they belong to the user or to one machine.

The Settings page saves each setting as soon as it changes (number fields when you leave them or press Enter), with a brief "Saved" beside the title of the card it's in. There is no Save button. A value that can't be used shows its error under the field and isn't saved.

**Synced preferences** (a table with sync fields):

- Favorites: up to 9 project slots (shared by hotkeys and Keypad).
- Idle threshold, long-running-timer nudge threshold, week start day, default currency.

**Device-local settings** (JSON file in the app data folder; never synced):

- `deviceId`, local API port and token, window position, hotkey registration results.

### Ordering

- Clients, and projects within each client, are in an order the user sets (drag, or Move Up / Move Down). Every list follows it: the Projects tab, Quick Switcher, project pickers, favorites, Totals and Billing.
- Each record stores a `sortKey`: a short string from fractional indexing. Lists sort by `sortKey`, then `id`. Moving an item gives only that item a new key between its new neighbours', so moves on different devices don't conflict.
- New clients and projects go at the end.

### Derived billing status of a session

- `billingBatchId` null → **unbilled**
- In a batch without `paidAt` → **billed**
- In a batch with `paidAt` → **paid**

---

## 6. Behavior rules

### Timers

- Only one timer runs at a time (enforced by the unique index in §5 as well as in the engine).
- Starting a project while another is running stops the current one at that same instant and starts the new one, in one transaction.
- Starting the project that is already running stops it (toggle behavior).
- The running timer is simply a session with `endedAt = null`, so it will sync naturally later.
- A timer never outlives the app: quitting Stint, or shutting down or signing out of the computer, stops it then. Stint never opens with a timer running. If it didn't get to stop one (a crash, power loss), it ends that timer at the last time Stint was known to be running, from a device-local heartbeat written once a minute (so at most a minute is lost). Until there's a web or mobile app to keep a timer going elsewhere, a timer running with no Stint open makes no sense.
- **Idle detection:** after a configurable idle period (default 15 min, using system idle time), when the user returns, prompt: keep the idle time, discard it (end the session when idle began), or discard and continue timing. System sleep/suspend and screen lock count as idle, starting from the moment they happened (system idle time can reset on wake, so these events are handled explicitly).
- **Long-running nudge:** notify after a configurable duration (default 4 hours).
- **"Stop at…":** end a running timer at a chosen past time.
- **Conflict rule (for later sync):** if two devices each have a running session, close the earlier one at the start time of the later one, or prompt the user.

### Editing

All editing is allowed on unbilled sessions:

- Change start/end times (validate end > start; warn on overlaps with other sessions).
- Move a session to another project/client.
- Split a session into two at a chosen time.
- Add a manual entry.
- Delete (soft delete).
- Several at once from the Time tab: make billable or non-billable, move to another project, or delete. All or nothing: billed sessions can't be selected, and the action is refused if any selected session is locked.

### Time tab

- Range: Today, This Week, Last Week, This Month, Last Month, All Time, or custom dates. For a day, week or month, the arrows step back and forward one period (never past the current one).
- Filters: a client or one of its projects (all clients by default), and billing: All, Billable, Non-Billable, Fixed Fee, Unbilled, Billed, Paid.
  - Billable means time billed by the hour: billable sessions on hourly projects, plus the overage part of retainer sessions (see Fixed-fee projects). A session that's only partly overage is listed with an "Overage" tag showing how much, and only that part counts in the header total.
  - Non-Billable: non-billable sessions on hourly projects. Fixed Fee: all sessions on fixed-fee projects.
  - Unbilled, Billed and Paid are about billing batches. Unbilled covers sessions on hourly projects outside a batch, and retainer sessions with overage that isn't billed yet. Billed and Paid cover every session in a batch, including a billed month's retainer sessions.
- Tick sessions with their boxes, or press on one box and drag down or up the list to give every row passed over the same state.
- The header's total and session count follow the range and filters.
- Range and filters stay as set until the app restarts.
- "Show Time" opens the Time tab filtered to a client or project (Billing: All): from a client's or project's ⋯ menu on the Projects tab (All Time), and from a client or project row on Totals (Totals' range, marked with a History icon).

### Locking

- Sessions in a billing batch are locked and read-only.
- A deliberate "Unlock" action (with confirmation) removes a session from its batch so it can be edited.
- A session billed with a month's overage is tagged "Billed with November Overage" (or "Paid with…"), and its locked dialog explains that billing a month's overage locks all its sessions. Unlocking it unlocks the whole month (see Overage in Billing).

### Billing batches

- Create: pick a client and which of its projects to bill (all by default, or the one Create Batch was opened for), and a date range. Stint gathers all unbilled, billable, finished sessions of those projects that _started_ within the range (whole sessions; running timers excluded); the user can deselect individual sessions before confirming. A batch always belongs to a client; which projects it covers is derived from its sessions, never stored.
- Record a free-text `reference` for where it was invoiced, a billed date, and an optional note.
- Each session records its effective rate (`billedRateCents`) and the batch records the rounding in effect, so later rate or setting changes never alter a sent invoice.
- Forgotten sessions can be added to an unpaid batch. For a batch whose sessions are all from one project, only that project's sessions are offered.
- Mark paid: set `paidAt` (date picker, defaults to today). Choosing another date and saving also marks the batch paid; the save button then reads "Save as Paid". The date can be changed later, like the billed date. Can be un-marked.
- Unlock one session (removes it from its batch, with confirmation). Un-bill a whole batch (releases all sessions) only when unpaid; mark it unpaid first.
- Views: unbilled time per client (hours and amount), outstanding batches (billed, not paid, with days waiting), paid history. Each batch shows its projects under the client ("Website", "Website, App", or "3 Projects"), and the batch dialog lists what was billed per project and rate (time after rounding, amount), like the invoice's lines. Each line's amount is rounded to the cent and the total is their sum.
- Non-billable time doesn't appear in billing views (it stays in the log and totals). Neither does time on fixed-fee projects, except finished months' retainer overage (see Overage in Billing): fees are invoiced outside Stint. Sessions already in a batch stay there if their project later becomes fixed-fee.
- Partial payments are out of scope for v1.
- **Rounding** (setting, off by default): round billed time up or to the nearest 1, 5, 6, 10, 15, 30, or 60 minutes. Applies to billing only; the log and totals always show actual time.
  - What's rounded (setting): each project's total in the batch (default), each project's time per day (days in the user's time zone), or each session. Sessions at different rates are never rounded together, so each rounded group is one invoice line.
  - Batches made before this setting existed rounded each session and keep doing so.
  - The setting is the default for new batches. Create Batch can change it for one batch (the rounding line in its summary opens the same three fields, with "Use Default" to go back); this never changes the setting.

### Backups

A backup is one SQLite file holding everything in the database: clients, projects, sessions, billing batches and synced preferences. Device-local settings (shortcuts, Keypad connection, window position) and per-device view state aren't included.

- **Made with** SQLite's `VACUUM INTO`, which writes a complete, consistent copy while Stint runs (including changes still in the write-ahead log). It's written to a temporary file next to the destination and renamed into place, so a failed backup never leaves a half-written file or replaces a good one.
- **A running timer** is saved as stopped at the moment of the backup, so restoring never brings back a timer that's been "running" since then. The exception is a timer a crash left running when an update's backup is made: it ends at Stint's last heartbeat, as it does in the live data (or is dropped with no heartbeat, like any leftover timer in §6 Timers).
- **Automatic, before updates:** when Stint opens a database whose schema is older than the app's, it backs it up before running the migrations, to `Backups/before-update-v{old}-{date-time}.db` in the app data folder. If that backup fails, Stint doesn't migrate: it shows the error and quits, leaving the data untouched. New (empty) databases aren't backed up.
- **Back Up…** (Settings → Backups): a Save dialog (starting in Documents, named `Stint Backup {date}.db`), then "Backed up to {file}" with Show in Folder.
- **Restore…** (Settings → Backups): an Open dialog, then Stint checks the file before anything changes:
  - It copies the file (and its `-wal` file, if there's one beside it, so a hand-made copy of the data folder works too) into the app data folder and opens the copy, never the original.
  - The copy must pass SQLite's quick check, have Stint's tables, and have a schema version Stint knows. A newer one is refused: "This backup is from a newer version of Stint. Update Stint, then restore it." Anything else unusable: "This file isn't a Stint backup, or it's damaged."
  - A running session in the copy is ended at the file's modified time (backups from Back Up… have none).
  - Then a confirmation: "Restore Backup?" / "This replaces all of Stint's data with the backup, last changed {date and time}: {n} clients, {n} projects, {n} sessions. Your current data is backed up first, so you can undo this by restoring that. Stint restarts to finish." / Cancel, Restore Backup. A running timer is stopped first.
  - Restoring backs up the current data to `Backups/before-restore-{date-time}.db` and restarts Stint, which swaps the backup in at launch, before opening the database. The old files are moved aside first and put back if the swap fails, so a failed restore leaves the data as it was. An older backup is brought up to date by the usual migrations when it opens.
- **Show Automatic Backups** opens the `Backups` folder.
- Stint keeps the 5 newest backups of each kind (before update, whatever the version; before restore) in `Backups` and deletes older ones. Backups saved with Back Up… are never touched.
- Sync (Phase 5) will need rules for restoring on a synced device; until then a restore only affects this computer.

### Deleting clients and projects

- Clients and projects can be deleted from their ⋯ menu, with a confirmation. If there is recorded time, the confirmation says how much and that its sessions will be deleted too (soft delete, like everything else).
- If any of the project's (or client's) sessions are in a billing batch, deleting is blocked so past invoices stay intact; the dialog offers Archive instead.

### Budgets

- A budget is a cap the user watches, not a limit Stint enforces: it never stops or blocks a timer and sends no notifications.
- Which sessions count (a running one included):
  - Hours cap: all of the project's time, billable or not. An hours cap measures time spent.
  - Money cap (hourly projects only): billable sessions only, since non-billable time has no money value.
- `total`: everything from the budget's `startsAt` on, billed or not.
- `week` / `month`: time within the current period only, so it resets automatically when a new period starts (no billing needed). Period boundaries use the local time zone; sessions crossing a boundary are clipped, as with totals.
- Hours cap: the sum of actual durations (billing rounding doesn't apply).
- Money cap: actual duration × rate, where billed sessions use their `billedRateCents` and unbilled ones the effective rate (project rate, else client rate). A money cap can't be set while the project has no effective rate; if the rate is removed later, the bar shows "No rate" instead of a percentage.
- Shown as a progress bar under the project row with a label like "45% of 20h" or "45% of $5,000". At 100% and above the bar turns the danger color and the label shows how far over it is (e.g. "112% of 20h"). Retainers with overage add it: "112% of 20h · 2:24 over · $240".
- Usage is derived from sessions, never stored. Resetting only moves the window: past periods are always worked out again from their sessions, so nothing is lost when a budget resets.

**History.** Budgets are kept as Budget records (§5), so past periods are measured against the terms they had.

- Editing a rolling budget (cap, fee, overage) applies from the start of the current period: the current period uses the new terms, earlier periods keep theirs. If a record already starts in the current period it's updated; otherwise a new record starts at the current period's start.
- Changing a rolling budget's reset day starts a new record at the start of the current period under the new reset day. The period before it ends there, so it may be shorter than usual.
- Editing a `total` budget updates its current record (raising or lowering the cap doesn't start a new one).
- Changing the period type (one-off ↔ rolling) or the project's billing type (hourly ↔ fixed-fee) starts a new record: at the current period's start for a rolling budget, from now for `total`. So a new one-off fee doesn't count the project's earlier hourly time, even when it's the project's first budget (otherwise a first budget covers all the project's time). A new record never starts before the current one; if it would, the current record is changed instead.
- When the switch is to a one-off budget and the project's current budget is one-off too (or it has none), the project form offers "Count the 9:18 already tracked toward this budget" (ticked). Ticked, the current record keeps its start and takes the new terms (with no budget yet, the new one covers all the project's time). For when the hours were really the same job, such as an hours budget that becomes a fixed fee.
- A new record never starts inside a month whose overage is billed (it starts when the latest billed month ends instead), so billed overage can't change.
- Restart Budget starts the new record exactly at the restart time, so the budget bar counts from then (a running session counts only its time after the restart). Only a `total` budget with a cap or fee can be restarted, and the new record stays `total`.
- Saving the project form without changing the budget saves no budget change. When a save would start a new record, the form says so ("Applies from Dec 1, the start of this period. Earlier periods keep their terms."; for removing a budget, "Ends the budget today. Budget History keeps it.").
- **Count Earlier Time…** (⋯ menu, with confirmation): shown when the project's one-off budget follows another one-off budget (or no budget) and there's time tracked before it started. The budget then starts where the earlier one did (or covers all the project's time), and the earlier record is removed, so its time counts toward this budget. Undoes a restart, or a switch that started the budget from now. Confirmation: "Count Earlier Time?" / "The 9:18 tracked since Oct 3, 2026 counts toward this budget. The earlier budget is removed from Budget History. Your tracked time doesn't change." / Cancel, Count Earlier Time.
- **Restart Budget** (⋯ menu, `total` budgets only, with confirmation): starts a new record from now, with the same terms or a new cap (and fee, for fixed-fee projects). The bar starts again from 0; earlier time isn't deleted and the previous budget stays in Budget History with its final usage. A running session is split across the two at the restart time for counting. Confirmation: "Restart Budget?" / "The budget bar starts again from 0 today. Your tracked time isn't deleted, and the previous budget stays in Budget History." / Cancel, Restart Budget.
- Removing a budget starts a record with no cap and no fee (from the current period's start for rolling budgets, from now for `total`), so the history stays.

**Budget History** (⋯ menu, on any project with a past or current budget): a dialog listing the project's periods, newest first.

- Rolling budgets: one row per period: dates, time used, cap, over/under (e.g. "+4:30" or "−1:50"), and for retainers the overage time and amount and the effective rate. The current period is included and marked as in progress. A finished month's overage is tagged Billed or Unbilled, or "1:00 Unbilled" when time was added after it was billed.
- `total` budgets: one row per budget (each restart), with its dates, final usage, cap, and for fixed-fee projects the fee and effective rate.
- A summary line above rolling budgets covers the last 6 complete periods (fewer if there aren't 6): "Averaging 22:40 of 20hr over the last 6 months, over in 4 of 6." This is for deciding whether a retainer's hours should change. "of 20hr" is left out when the cap changed during those periods.
- History starts at the project's first session (a budget covering all time doesn't list the years before it). Every period from then on is listed, including ones with no time. Stretches with no budget aren't listed. Usage and overage are measured exactly as the budget bar and the overage in Totals measure them, so they always agree.

### Fixed-fee projects

A project with `billingType` `fixed` is paid a set fee rather than by the hour, and invoiced outside Stint. Time is still tracked on it like any project.

- Terms live on its Budget record: `feeCents` and `period`: `total` = a one-off fee, `month` = a monthly retainer. An hours cap is optional (a fixed project can just track how long it took). Money caps aren't offered.
- Sessions on fixed-fee projects carry no money of their own. The session Billable toggle is hidden for them, and their `billable` flag is ignored (kept, so switching the project back to hourly restores it).
- **Effective rate**: (fee + overage amount) ÷ time spent in the period, for `total` since the budget's `startsAt`. Shown on the budget bar's label ("45% of 20h · $222/hr"), or in its place when there's no cap ("31:00 · $64/hr"), and in Budget History. "—" until time is tracked.
- **Retainer overage** (`month` budget with an hours cap and `overage` `hourly`):
  - Each period's time fills the cap first, in the order it was worked (sessions sorted by start, clipped to the period). Time past the cap is overage. A session that crosses the cap is split at that point for counting.
  - Sessions billed with the month's overage fill the cap before any others, so time added to a billed month later is new, unbilled overage and the billed figures never change.
  - Its amount is the exact overage time × the effective rate (project rate, else client rate); billing rounding only applies on the Billing page. Without a rate, the overage time shows with "No rate". Until it's billed (see Overage in Billing), it uses the current rate.
  - Unused hours don't roll over to the next period.
- **Overage in Billing**: retainer overage is usually invoiced on the following month's retainer invoice, so a finished month's overage is billed through Stint like hourly time, so it can be marked billed and paid:
  - A month is finished once it has ended and no timer is running in it. Its overage is counted in the client's unbilled total on the Billing page. The current month, still growing, is never offered.
  - Create Batch lists each finished month as one row above the sessions: "November Overage · Monthly Retainer · 23 sessions · 2:05". A month is included when its last day is in the chosen dates (the default dates cover everything unbilled). Its overage can also be added to an unpaid batch.
  - While a month is ticked, a note under it says what billing it locks: "Billing November's overage locks all 23 sessions on Monthly Retainer in November (41:30), including time within the included hours, so the overage can't change after it's billed."
  - Billing it puts all of that month's sessions on the project into the batch, marked `billedOverage`, so they lock like any billed session (Billable flag or not); the batch counts only their overage time. Because every session behind the figure is locked and fills the cap first, the billed overage can't change afterwards and no total is stored. Sessions keep `billedRateCents` as usual, so the amount keeps the rate it was billed at.
  - A session that crosses into a month not being billed (say 10pm on 31 October to 2am on 1 November) counts only its piece in the billed month, and billing splits it at the month's end: the October piece is billed, the November piece stays unbilled as a new session. So every billed session lies within its month.
  - Time added to a billed month later is that month's new overage and can be billed in a later batch. Billed time counts batch by batch, oldest batch first, so a later batch never changes an earlier one's figure. While a later batch bills a month, the earlier batch's share of it can't be unlocked or un-billed, and the month can't be added to the earlier batch: "This month's overage is also billed in a later batch. Take it out of that one first."
  - The batch shows one line per month: "Monthly Retainer · November Overage · 2:05 · $135.42". The month's overage is rounded once as a total, whatever the rounding setting covers.
  - Unlocking any of the month's sessions unlocks the whole month, with confirmation: "Unlocking this session unlocks all 23 November sessions on Monthly Retainer and takes November's overage (2:05 · $135.42) out of this batch." Un-billing the batch releases it too. The month's overage is then unbilled again.
  - The Unbilled filter, CSV and the Local API's `unbilledSeconds` and `unbilledAmounts` include finished months' unbilled overage. A billed session's CSV status is its batch status, and its overage column shows its overage time.
  - Months whose overage is 0 have nothing to bill and are never listed.
- Changing a project from hourly to fixed-fee asks for the fee and period. If it has unbilled billable time, the dialog says how much will leave Billing. Sessions aren't changed. Changing back to hourly keeps the Budget records (the fee is ignored while hourly), and the project's time returns to Billing.
- Local API: a running session on a fixed-fee project is sent with `billable: false` and `rate: null`, and its time isn't in `unbilledSeconds` (a month's overage is counted once the month is finished). No protocol change.

### Totals & reporting

- Totals for today, this week, custom range, or all time; grouped by client and by project.
- Totals have the Time tab's client/project and billing filters (remembered between launches), in the heading row beside Export CSV. Both tabs use the small (button-height) dropdowns. Figures, tables, By Day and CSV export all follow them, and Show Time carries the billing filter over.
- Sessions that cross a range boundary (e.g. midnight, week start) are clipped to the range when totaling. Day/week boundaries use the local time zone.
- Amounts = hours × effective rate (project rate, else client rate). Fixed-fee time adds no amount except its overage, at its exact time × the effective rate, as everywhere outside the Billing page. Time billed before a project became fixed-fee stays billable at its billed rate. Fees aren't added to Totals.
- With the Billable filter, Totals shows exactly the time billed by the hour: hourly billable time plus retainer overage, clipped the same way.
- Amounts in different currencies are never summed together; money totals are grouped by currency.
- CSV export of sessions for any range (include client, project, start, end, duration, note, billing status, batch reference, and for fixed-fee projects "Fixed Fee" as the billing status of unbilled sessions and the session's overage duration). Cells beginning with `=`, `+`, `-`, or `@` are escaped so spreadsheet apps don't evaluate them as formulas.

---

## 7. Desktop UX surfaces

**Main window:** a tab bar (Projects, Time, Totals, Billing) with settings and the running timer on its right; client/project list with start buttons; session log (grouped by day) with inline editing; totals; billing view.

- **Running timer pill:** shows the project, client, elapsed time, "Stop at…" and Stop. While running, its border is the client's color and its background a translucent tint of it. While idle it stays in place, muted and disabled, so nothing moves when a timer starts or stops.
- **Projects tab:** one card per client with the client's color as a bar on its left edge. The header shows name, rate, a ⋯ menu, the total, and a chevron to collapse the card. Collapsed cards stay collapsed across restarts (remembered per device).
  - Project rows show name, favorite slot badge, rate, a ⋯ menu, time, and a start/stop button. A "Non-billable" pill appears only on non-billable projects; fixed-fee projects show a "Fixed Fee" or "Retainer" pill instead, and their fee ("$2,000" or "$2,000/mo") in place of the rate. Projects with a budget show the budget bar.
  - The ⋯ menus hold Edit, Archive/Unarchive, and Delete. Project menus also hold Restart Budget (`total` budgets) and Budget History (when there's a past or current budget).
  - Time on a project row is its unbilled billable time (all time, including a running session), so it resets when the client is billed. A non-billable project's row shows its non-billable time instead (which is never billed). A fixed-fee project's row shows its time in the current budget period (this month for a retainer, since the budget started for a one-off). The client total is the sum of its hourly projects' unbilled billable time, whichever kind of project it's on; fixed-fee time isn't included.
  - The project form has Billing: Hourly / Fixed Fee. Hourly shows today's fields (rate, Billable by default, budget). Fixed Fee shows Fee, Period (One-Off / Monthly), Included Hours (optional), Overage (None / Bill Hourly; Monthly with Included Hours only) and Hourly Rate (shown only when Overage is Bill Hourly, since nothing else on a fixed-fee project uses it).
  - When a project has both kinds of time, the other kind shows in small type under its time, as hours:minutes with a dollar icon (crossed out for non-billable): "+$0:45". The client total does the same with its projects' non-billable time, and shows hours:minutes rather than seconds. Hovering a time explains what it counts.
  - While one of a client's projects is running, its card has a soft glow in the client's color.
  - Search opens the quick switcher. "Show archived" toggles archived clients and projects.

**Tray / menu bar:**

- macOS: menu bar icon (template image for light/dark) with the running time shown as text next to it, as hours:minutes (`1:23`) to keep the menu bar calm. The app and tooltips show seconds.
- Windows: system tray icon with tooltip showing running project and time.
- Menu: running timer + stop, favorites, "Open Stint," quick switcher, settings, quit.
- Closing the main window keeps Stint running in the tray/menu bar (hotkeys and the timer keep working). Quit from the menu exits. On Windows, the first close shows a notification explaining this.
- Launch at login: a Settings checkbox, off by default (device-local).

**Favorites:** up to 9 project slots, a synced preference, assigned in Settings. Shared by hotkeys and the tray menu. (Keypad keys pick their project directly; see §9.)

**Global hotkeys (fully customizable per action, device-local):**

| Action                                                           | macOS default    | Windows default      |
| ---------------------------------------------------------------- | ---------------- | -------------------- |
| Favorite slots 1–9 (start/switch; press the running one to stop) | `Cmd+Option+1…9` | `Ctrl+Shift+Alt+1…9` |
| Stop                                                             | `Cmd+Option+0`   | `Ctrl+Shift+Alt+0`   |
| Quick switcher                                                   | `Cmd+Option+K`   | `Ctrl+Shift+Alt+K`   |

- Windows avoids plain `Ctrl+Alt`: on many European layouts it equals AltGr, and global `Ctrl+Alt+digit` shortcuts would block typing characters like `{` or `@`.
- macOS avoids `Cmd+Option+Space`: it opens Finder's search window by default.
- Quick switcher: small always-on-top palette; type to fuzzy-search client/project, Enter to start.
- Handle registration failures gracefully (another app may own a shortcut) and show which ones failed in settings.

**Visual design:** Nicholas will provide the visual design. All styling is driven by design tokens (CSS variables) in `packages/ui`. Dark mode only for now; light mode can be added later as a second set of token values. Text uses Space Grotesk and Space Mono (timers and times), bundled with the app (SIL Open Font License 1.1). The Keypad plugin bundles Space Grotesk only; Space Mono is too wide for the keys. UI icons use the Lucide library (`lucide-react`, ISC). App and tray icons are placeholders until Nicholas supplies them.

---

## 8. Local API (app ↔ Keypad plugin)

- WebSocket server on `127.0.0.1`, default port configurable in settings.
- Auth: the app generates a random token stored in its app data folder; clients send it in the first message. Reject unauthenticated connections.
- JSON messages. Keep the canonical definition in `docs/protocol.md` and version it (`"v": 1`).

**Client → app commands**

- `hello { token, client: "logi-keypad", v }`
- `start { projectId }`
- `stop {}`
- `toggle { projectId }`
- `openSwitcher {}`
- `getState {}`

**App → client events**

- `state { running: { sessionId, projectId, clientId, startedAt } | null, favorites: [...], totals: { todaySeconds, weekSeconds, unbilledSeconds, unbilledAmounts: [{ currency, cents }] } }`
- Sent on connect, on any change, and at least once per minute. Clients compute live elapsed time from `startedAt` themselves; the app does not push every second.
- `projects { list: [{ id, clientId, name, clientName, color }] }` for plugin configuration pickers.
- `error { code, message }`

---

## 9. MX Keypad plugin (C#, Logi Actions SDK)

Hardware: MX Keypad has 9 LCD keys and page buttons. The plugin is a thin client over the Local API.

**Actions (assignable to keys in Logi Options+):**

- **Project**: a one-press key for one project. Options+ lists every active project under Projects > client > project (one parameter per project, nested with `###`); dragging one onto a key binds it. Drawn live: idle shows the name + client color bar, running fills with the client color + elapsed time. Press: toggle. A key whose project was archived or deleted shows it's unavailable.
- **All projects** (a dynamic folder, also under Projects): the key says "All Projects" (Options+ only redraws a folder's own key when the main page is shown again, so live info there would go stale). Pressing it opens a page of Project keys, one per active project; pressing one toggles it and closes the page. The page uses Project keys (widgets, full size) because Options+ draws a folder's own keys inset on its folder tile; the folder key itself is drawn that way.
- **Now running**: the running project in its client's color with the live elapsed time, or "No Timer". Press: stop.
- **Today**, **This week**, **Unbilled time**, **Unbilled amount**: one action each. They count up live while a timer runs, using the running timer's `billable` and `rate`.
- **Quick switcher** (opens the palette in the app).

**Rendering & behavior:**

- Plugin-drawn keys are widgets (`IsWidget`) with a single-space display name: Options+ then shows the plugin's image as is, with no text over it and no icon editing. Editing a key's icon in Options+ saves a snapshot and Options+ stops asking the plugin for new images, freezing the key.
- An action with per-key choices must use the SDK's parameterless base constructor and add its parameters in the constructor (Options+ lists only those). The plugin keeps the last project list on disk so it has projects before the app connects.
- Redraw running-time keys once per second and total keys every 5 seconds while a timer runs; others only on state change.
- If the app is not reachable: show a clear "Stint offline" key state and retry the connection with backoff.
- Target the .NET version that matches the installed Logi Plugin Service; verify at build time. Logi Plugin Service 6.4 bundles .NET 10, so the plugin targets `net10.0` and building needs the .NET 10 SDK.
- Use the SDK's dev link/hot-reload workflow during development.

The C# plugin should stay small. Include clear comments, since the owner is new to C#.

---

## 10. Future: accounts, sync, PWA

- Sync layer on top of the local database, using the sync-ready fields in §5. Last-write-wins per record by `updatedAt`, soft deletes propagate, running-timer conflicts resolved per §6. Device-local settings never sync.
- Web app in `apps/web` reuses `packages/ui` and `packages/core`, built as a responsive PWA: installable to the home screen, offline app shell, notifications (e.g. long-running timer).
- Desktop is the fully offline machine; the PWA is a usually-online companion.
- Backend choice is deferred; do not couple core logic to any specific provider.
- Restoring a backup (§6 Backups) on a synced device must be decided then: for example, restored records win only on this device, or a restore asks whether to replace the synced data.

---

## 11. Distribution & updates

- **Builds:** GitHub Actions runs on GitHub-hosted macOS and Windows runners. Pushing a version tag (`v*`) builds installers for both platforms and uploads them to a draft GitHub Release, which the owner publishes manually.
  - macOS: separate DMGs for Apple Silicon (arm64) and Intel (x64).
  - Windows: NSIS installer (x64).
- **Signing:** builds are unsigned for now. Windows shows a SmartScreen warning on first install; macOS requires "Open Anyway" in System Settings → Privacy & Security after each install. Revisit signing/notarization later (Apple Developer Program, Windows code-signing certificate).
- **Windows updates:** electron-updater reads the GitHub Release, downloads in the background, and installs on next restart.
- **macOS updates:** silent install requires a signed app, so Stint checks the latest GitHub Release on launch and once a day, and if newer, shows a dialog that opens the matching DMG download in the browser.

---

## 12. Build phases

1. **Core desktop app** — monorepo scaffold, CI + release workflow, Electron app on macOS + Windows, SQLite with sync-ready schema, clients/projects/sessions CRUD, start/stop/switch, session log, editing (times, move, split, manual, delete), totals, CSV export, idle detection, long-running nudge, update check (§11).
2. **Tray/menu bar + global hotkeys** — favorites, stop, quick switcher.
3. **Billing batches** — create, lock, unlock, mark paid, billing views, `billedRateCents`.
4. **Local API + MX Keypad plugin** — WebSocket server, `docs/protocol.md`, C# plugin with the actions above.
   - **Backups** (added after Phase 4): automatic backups before migrations, Back Up… and Restore… (§6 Backups). Ships before the next schema change.
   - **Fixed-fee projects and budget history** (added after Phase 4, before sync), in three parts:
     - Part 1: Budget records and the migration, `billingType`, fixed-fee projects (fee, period, hidden Billable toggle, row time, pill), hours caps counting all time, effective rate, retainer overage, the Billable / Fixed Fee filters, Totals and CSV.
     - Part 2: budget history rules (edits from the current period, reset-day changes, removing a budget), Restart Budget, Budget History dialog and its summary line.
     - Part 3: Overage in Billing (finished months' retainer overage as a billable line, batched with that month's sessions).
5. **Accounts + sync.**
6. **PWA web app.**

### Phase 1 acceptance criteria

- Installs and runs on both macOS and Windows, from installers built by GitHub Actions.
- Can create clients and projects, start/stop/switch timers, and only one timer ever runs.
- Quitting, shutting down, or a crash stops the running timer; Stint never opens with one running.
- Sessions can be edited, moved, split, added manually, and deleted.
- Totals by day/week/range and by client/project are correct, including a running session and sessions crossing midnight.
- CSV export works.
- Windows auto-updates from a GitHub Release; macOS prompts to download a newer release.
- Core logic in `packages/core` has unit tests (time math, totals, split, overlap detection, rate resolution).

---

## 13. License & public repository

Stint is open source under **GPL-3.0-or-later** and hosted publicly at `github.com/nlucaccioni/stint`.

- `LICENSE` at the repo root contains the full, unmodified GPL-3.0 text.
- SPDX header in source files: `// SPDX-License-Identifier: GPL-3.0-or-later`.
- `"license": "GPL-3.0-or-later"` in every `package.json`.
- **Dependency compatibility:** only add dependencies whose licenses are GPL-3.0-compatible (MIT, BSD, ISC, Apache-2.0, MPL-2.0, LGPL, GPL are fine). Flag anything else before adding it. CI runs a license check. Approved exception: the Space Grotesk and Space Mono fonts (SIL OFL 1.1), bundled as separate font files.
- **Keypad plugin:** licensed **MIT**, separately from the app. It is a separate program that talks to Stint only over the WebSocket protocol, so it is not a derivative of the GPL app, and MIT lets it link with Logitech's proprietary `PluginApi.dll` without a GPL exception. `plugins/logi-keypad/LICENSE` holds the MIT text and plugin files use `// SPDX-License-Identifier: MIT`. Never commit Logitech's DLLs or other SDK binaries; reference them from the local Logi Options+ install at build time.
- **Future sync server (Phase 5):** may be licensed AGPL-3.0 (compatible with GPL-3.0) if protection against closed hosted forks is wanted. Decide then.
- **App stores:** GPL conflicts with Mac App Store terms. If store distribution is ever wanted, outside contributions would need a CLA so the owner can dual-license.
- **Repo hygiene:** no secrets in git. Future sync/backend credentials live in `.env` files that are gitignored, with a committed `.env.example`. The local API token is generated at runtime and stored in the user's app data folder, never in the repo.
- README includes what Stint is, screenshots (later), build instructions for macOS and Windows, the license, and a note that Logitech, Logi, and MX Keypad are trademarks of Logitech and Stint is not affiliated with or endorsed by Logitech.

---

## 14. Open questions

- Partial payments on a billing batch: needed eventually? (Out of scope for v1.)
- Sync backend choice (Phase 5).
- Code signing for macOS/Windows: if and when.
- Fixed fees: invoicing them through billing batches (out of scope for now; invoiced outside Stint).
- Fees in Totals (e.g. an income view that adds retainer fees to hourly amounts).
- Retainer overage at a rate of its own, and keeping that rate per period so later rate changes don't alter past overage.
- Rollover of unused retainer hours; weekly retainers.
