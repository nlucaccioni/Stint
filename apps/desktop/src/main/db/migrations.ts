// SPDX-License-Identifier: GPL-3.0-or-later
// Database schema, as an ordered list of migrations. SQLite tracks which have run
// in `PRAGMA user_version`. To change the schema, append a new entry — never edit
// one that has shipped, since existing databases have already run it.
//
// Conventions (SPEC.md §5):
// - IDs are UUIDv7 text; timestamps are integer UTC ms; money is integer cents.
// - Booleans are INTEGER 0/1. Tables are STRICT so SQLite enforces column types.
// - No foreign-key constraints: once sync exists, records can arrive in any order
//   (a session before its project), so relationships are enforced by the app.

export const migrations: readonly string[] = [
  // 1 — clients, projects, sessions
  `
  CREATE TABLE clients (
    id                TEXT PRIMARY KEY NOT NULL,
    name              TEXT NOT NULL,
    color             TEXT NOT NULL,
    hourly_rate_cents INTEGER CHECK (hourly_rate_cents >= 0),
    currency          TEXT NOT NULL,
    archived          INTEGER NOT NULL DEFAULT 0,
    created_at        INTEGER NOT NULL,
    updated_at        INTEGER NOT NULL,
    device_id         TEXT NOT NULL,
    deleted_at        INTEGER
  ) STRICT;

  CREATE TABLE projects (
    id                  TEXT PRIMARY KEY NOT NULL,
    client_id           TEXT NOT NULL,
    name                TEXT NOT NULL,
    color               TEXT,
    hourly_rate_cents   INTEGER CHECK (hourly_rate_cents >= 0),
    billable_by_default INTEGER NOT NULL DEFAULT 1,
    archived            INTEGER NOT NULL DEFAULT 0,
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL,
    device_id           TEXT NOT NULL,
    deleted_at          INTEGER
  ) STRICT;
  CREATE INDEX projects_client_id ON projects (client_id);

  CREATE TABLE sessions (
    id               TEXT PRIMARY KEY NOT NULL,
    project_id       TEXT NOT NULL,
    started_at       INTEGER NOT NULL,
    ended_at         INTEGER CHECK (ended_at IS NULL OR ended_at > started_at),
    note             TEXT NOT NULL DEFAULT '',
    billable         INTEGER NOT NULL,
    billing_batch_id TEXT,
    source           TEXT NOT NULL CHECK (source IN ('timer', 'manual', 'split')),
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL,
    device_id        TEXT NOT NULL,
    deleted_at       INTEGER
  ) STRICT;
  CREATE INDEX sessions_started_at ON sessions (started_at);
  CREATE INDEX sessions_project_id ON sessions (project_id);

  -- At most one running timer, enforced by the database itself: every running,
  -- non-deleted session indexes the same constant value, so a second one is rejected.
  CREATE UNIQUE INDEX sessions_one_running ON sessions ((1))
    WHERE ended_at IS NULL AND deleted_at IS NULL;
  `,

  // 2 — synced preferences. One row per setting, and the row's id is the setting's
  // name (e.g. 'idleMinutes') rather than a random UUID, so when sync arrives two
  // devices changing the same setting update the same record (last write wins).
  `
  CREATE TABLE preferences (
    id         TEXT PRIMARY KEY NOT NULL,
    value      TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    device_id  TEXT NOT NULL,
    deleted_at INTEGER
  ) STRICT;
  `,

  // 3 — billing batches, and the rate each session was billed at.
  `
  ALTER TABLE sessions ADD COLUMN billed_rate_cents INTEGER CHECK (billed_rate_cents >= 0);
  CREATE INDEX sessions_billing_batch_id ON sessions (billing_batch_id);

  CREATE TABLE billing_batches (
    id               TEXT PRIMARY KEY NOT NULL,
    client_id        TEXT NOT NULL,
    range_start      INTEGER NOT NULL,
    range_end        INTEGER NOT NULL,
    reference        TEXT NOT NULL DEFAULT '',
    billed_at        INTEGER NOT NULL,
    paid_at          INTEGER,
    note             TEXT NOT NULL DEFAULT '',
    rounding_minutes INTEGER NOT NULL DEFAULT 0 CHECK (rounding_minutes >= 0),
    rounding_mode    TEXT NOT NULL DEFAULT 'up' CHECK (rounding_mode IN ('up', 'nearest')),
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL,
    device_id        TEXT NOT NULL,
    deleted_at       INTEGER
  ) STRICT;
  CREATE INDEX billing_batches_client_id ON billing_batches (client_id);
  `,

  // 4 — project budgets: a cap in minutes or cents, fixed or rolling weekly/monthly.
  `
  ALTER TABLE projects ADD COLUMN budget_minutes INTEGER CHECK (budget_minutes > 0);
  ALTER TABLE projects ADD COLUMN budget_cents INTEGER CHECK (budget_cents > 0);
  ALTER TABLE projects ADD COLUMN budget_period TEXT NOT NULL DEFAULT 'total'
    CHECK (budget_period IN ('total', 'week', 'month'));
  ALTER TABLE projects ADD COLUMN budget_reset_day INTEGER NOT NULL DEFAULT 1
    CHECK (budget_reset_day BETWEEN 1 AND 28);
  `,

  // 5 — user-defined order for clients and projects (core order.ts). Existing rows
  // keep today's A–Z order: fixed-width keys from their alphabetical position.
  `
  ALTER TABLE clients ADD COLUMN sort_key TEXT NOT NULL DEFAULT '';
  ALTER TABLE projects ADD COLUMN sort_key TEXT NOT NULL DEFAULT '';
  UPDATE clients SET sort_key = (
    SELECT 'a' || printf('%06d', r.n) FROM (
      SELECT id, row_number() OVER (ORDER BY name COLLATE NOCASE, id) AS n FROM clients
    ) AS r WHERE r.id = clients.id
  );
  UPDATE projects SET sort_key = (
    SELECT 'a' || printf('%06d', r.n) FROM (
      SELECT id, row_number() OVER (PARTITION BY client_id ORDER BY name COLLATE NOCASE, id) AS n
      FROM projects
    ) AS r WHERE r.id = projects.id
  );
  `,

  // 6 — what billing rounding applies to. Existing batches rounded each session,
  // so they keep that and their totals don't change.
  `
  ALTER TABLE billing_batches ADD COLUMN rounding_scope TEXT NOT NULL DEFAULT 'session'
    CHECK (rounding_scope IN ('project', 'day', 'session'));
  `,

  // 7 — the time zone a batch was billed in, so rounding per day keeps its days if
  // the user later travels. Existing batches get NULL and use the current zone.
  `
  ALTER TABLE billing_batches ADD COLUMN time_zone TEXT;
  `,

  // 8 — fixed-fee projects, and budgets as dated records (SPEC.md §5 Budget), so
  // past periods keep the terms they had. Each project's budget is copied into a
  // record covering all its time (starts_at 0); the old budget_* columns on
  // projects are no longer read or written. A record's id is a UUIDv7 built from
  // the migration time and random bits, like the app's own ids.
  `
  ALTER TABLE projects ADD COLUMN billing_type TEXT NOT NULL DEFAULT 'hourly'
    CHECK (billing_type IN ('hourly', 'fixed'));

  CREATE TABLE budgets (
    id          TEXT PRIMARY KEY NOT NULL,
    project_id  TEXT NOT NULL,
    starts_at   INTEGER NOT NULL,
    cap_minutes INTEGER CHECK (cap_minutes > 0),
    cap_cents   INTEGER CHECK (cap_cents > 0),
    period      TEXT NOT NULL CHECK (period IN ('total', 'week', 'month')),
    reset_day   INTEGER NOT NULL CHECK (reset_day BETWEEN 1 AND 28),
    fee_cents   INTEGER CHECK (fee_cents > 0),
    overage     TEXT NOT NULL DEFAULT 'none' CHECK (overage IN ('none', 'hourly')),
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    device_id   TEXT NOT NULL,
    deleted_at  INTEGER,
    CHECK (cap_minutes IS NULL OR cap_cents IS NULL)
  ) STRICT;
  CREATE INDEX budgets_project_id ON budgets (project_id, starts_at);

  INSERT INTO budgets (id, project_id, starts_at, cap_minutes, cap_cents, period, reset_day,
    created_at, updated_at, device_id, deleted_at)
  SELECT
    lower(
      substr(printf('%012x', m.now), 1, 8) || '-' || substr(printf('%012x', m.now), 9, 4) ||
      '-7' || substr(hex(randomblob(2)), 2, 3) ||
      '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2, 3) ||
      '-' || hex(randomblob(6))
    ),
    p.id, 0, p.budget_minutes, p.budget_cents, p.budget_period, p.budget_reset_day,
    m.now, m.now, p.device_id, NULL
  FROM projects AS p, (SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER) AS now) AS m
  WHERE p.budget_minutes IS NOT NULL OR p.budget_cents IS NOT NULL;
  `,

  // 9 — sessions billed as part of a retainer month's overage (SPEC.md §6
  // "Overage in Billing"), so their batch counts only their overage time. Existing
  // billed sessions were billed by the hour.
  `
  ALTER TABLE sessions ADD COLUMN billed_overage INTEGER NOT NULL DEFAULT 0
    CHECK (billed_overage IN (0, 1));
  `,
]
