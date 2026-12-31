// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createApiHandlers, type ApiHandlers } from './api'
import { NO_BUDGET, start } from '@stint/core'
import { openDatabase, type Db } from './db/connection'
import { applySessionChanges } from './db/sessions'
import { toResult } from './result'
import type { TimerState } from '../shared/api'

const NOW = Date.UTC(2026, 2, 10, 9)
const MIN = 60_000
let api: ApiHandlers
let db: Db
let clock: number
let timerEvents: TimerState[]
let catalogEvents: number

beforeEach(() => {
  db = openDatabase(':memory:')
  clock = NOW
  timerEvents = []
  catalogEvents = 0
  api = createApiHandlers({
    db,
    deviceId: 'dev-test',
    appInfo: { version: '0.0.0', platform: 'win32' },
    now: () => clock,
    timeZone: () => 'UTC',
    onTimerChanged: (state) => timerEvents.push(state),
    onCatalogChanged: () => catalogEvents++,
  })
})

const acme = { name: 'Acme', color: '#336699', hourlyRateCents: 10_000, currency: 'USD' }

it('announces every client, project and budget change', () => {
  const announced = <T>(change: () => T): T => {
    const before = catalogEvents
    const result = change()
    expect(catalogEvents).toBe(before + 1)
    return result
  }
  const client = announced(() => api.createClient(acme))
  const project = announced(() =>
    api.createProject({
      clientId: client.id,
      name: 'Site',
      hourlyRateCents: null,
      billableByDefault: true,
      budget: { ...NO_BUDGET, capMinutes: 60 },
    }),
  )
  announced(() => api.updateClient(client.id, { name: 'Acme Co' }))
  announced(() => api.moveClient(client.id, null))
  announced(() => api.updateProject(project.id, { name: 'Website' }))
  announced(() => api.moveProject(project.id, null))
  announced(() => api.restartBudget(project.id, { capMinutes: 90, capCents: null, feeCents: null }))
  announced(() => api.deleteProject(project.id))
  announced(() => api.deleteClient(client.id))
})

describe('clients', () => {
  it('creates and lists clients', () => {
    const created = api.createClient(acme)
    expect(created).toMatchObject({
      ...acme,
      archived: false,
      deviceId: 'dev-test',
      createdAt: NOW,
    })
    expect(api.listClients()).toEqual([created])
  })

  it('updates a client and returns the saved record', () => {
    const { id } = api.createClient(acme)
    expect(api.updateClient(id, { name: 'Acme Co', archived: true })).toMatchObject({
      name: 'Acme Co',
      archived: true,
    })
  })

  it('reports rule violations with their code', () => {
    expect(toResult(() => api.createClient({ ...acme, name: ' ' }))).toEqual({
      ok: false,
      error: { code: 'invalid-name', message: 'Name is required.' },
    })
    expect(toResult(() => api.updateClient('missing', { name: 'x' }))).toMatchObject({
      ok: false,
      error: { code: 'not-found' },
    })
  })
})

describe('projects', () => {
  it('creates a project under an existing client', () => {
    const client = api.createClient(acme)
    const project = api.createProject({
      clientId: client.id,
      name: 'Website',
      hourlyRateCents: null,
      billableByDefault: true,
    })
    expect(api.listProjects()).toEqual([project])
    expect(api.updateProject(project.id, { name: 'Site' }).name).toBe('Site')
  })

  it('changing Billable moves unbilled time only when asked, in both directions', () => {
    const client = api.createClient(acme)
    const project = api.createProject({
      clientId: client.id,
      name: 'Website',
      hourlyRateCents: null,
      billableByDefault: true,
    })
    api.toggleTimer(project.id)
    clock += 10 * MIN
    api.toggleTimer(project.id)
    clock += MIN
    api.toggleTimer(project.id) // still running
    const billable = () => api.listSessions({ start: 0, end: clock + 1 }).map((s) => s.billable)

    api.updateProject(project.id, { billableByDefault: false })
    expect(billable()).toEqual([true, true])
    api.updateProject(project.id, { billableByDefault: true })
    api.updateProject(project.id, { billableByDefault: false }, true)
    expect(billable()).toEqual([false, false])
    api.updateProject(project.id, { billableByDefault: true }, true)
    expect(billable()).toEqual([true, true])
  })

  it('saves, edits and clears a budget', () => {
    const client = api.createClient(acme)
    const budget = { ...NO_BUDGET, capMinutes: 1200, period: 'month', resetDay: 15 } as const
    const project = api.createProject({
      clientId: client.id,
      name: 'Retainer',
      hourlyRateCents: null,
      billableByDefault: true,
      budget,
    })
    expect(api.listProjects()).toEqual([project])
    const [record] = api.listBudgets()
    expect(record).toMatchObject({ projectId: project.id, startsAt: 0, ...budget })

    // A new cap applies from the start of the current period (15 February, the
    // reset day before 10 March); earlier periods keep 20 hours.
    const feb15 = Date.UTC(2026, 1, 15)
    api.updateProject(project.id, { budget: { ...budget, capMinutes: 1500 } })
    expect(api.listBudgets()).toEqual([
      expect.objectContaining({ id: record!.id, capMinutes: 1200 }),
      expect.objectContaining({ startsAt: feb15, capMinutes: 1500 }),
    ])
    // Edited again in the same period: that record changes.
    api.updateProject(project.id, { budget: { ...budget, capMinutes: 1800 } })
    expect(api.listBudgets().map((b) => b.capMinutes)).toEqual([1200, 1800])
    // Removed: the period gets an empty record, so the history stays.
    api.updateProject(project.id, { budget: null })
    expect(api.listBudgets()).toEqual([
      expect.objectContaining({ capMinutes: 1200 }),
      expect.objectContaining({ startsAt: feb15, ...NO_BUDGET }),
    ])
    // Saving the form again with no budget changes nothing.
    api.updateProject(project.id, { name: 'Renamed', budget: null })
    expect(api.listBudgets()).toHaveLength(2)
  })

  it('makes a project fixed-fee only with a fee, and keeps the fee if it goes back to hourly', () => {
    const client = api.createClient(acme)
    const project = api.createProject({
      clientId: client.id,
      name: 'Retainer',
      hourlyRateCents: null,
      billableByDefault: true,
    })
    expect(toResult(() => api.updateProject(project.id, { billingType: 'fixed' }))).toMatchObject({
      ok: false,
      error: { code: 'invalid-budget' },
    })
    const retainer = {
      ...NO_BUDGET,
      feeCents: 200_000,
      period: 'month',
      capMinutes: 600,
      overage: 'hourly',
    } as const
    expect(
      api.updateProject(project.id, { billingType: 'fixed', budget: retainer }).billingType,
    ).toBe('fixed')
    expect(api.updateProject(project.id, { billingType: 'hourly' }).billingType).toBe('hourly')
    // The retainer started this month (not all time, as it came with the switch);
    // switching back within the month changes that record, keeping the fee.
    expect(api.listBudgets()).toEqual([
      expect.objectContaining({ startsAt: Date.UTC(2026, 2, 1), ...retainer }),
    ])
    // Going back to fixed-fee needs nothing more: the fee is still there.
    expect(api.updateProject(project.id, { billingType: 'fixed' }).billingType).toBe('fixed')
  })

  it('restarts a one-off budget from now, keeping the old record', () => {
    const client = api.createClient(acme)
    const total = { ...NO_BUDGET, capMinutes: 600 }
    const project = api.createProject({
      clientId: client.id,
      name: 'Launch',
      hourlyRateCents: null,
      billableByDefault: true,
      budget: total,
    })
    clock += 60_000
    const restart = { capMinutes: 900, capCents: null, feeCents: null }
    const record = api.restartBudget(project.id, restart)
    expect(record).toMatchObject({ startsAt: clock, capMinutes: 900 })
    expect(api.listBudgets().map((b) => b.capMinutes)).toEqual([600, 900])
    // A rolling budget can't be restarted.
    api.updateProject(project.id, { budget: { ...total, period: 'month' } })
    expect(toResult(() => api.restartBudget(project.id, restart))).toMatchObject({
      ok: false,
      error: { code: 'invalid-budget' },
    })
  })

  it('counts an hours budget’s time toward a fixed fee, when switching or after', () => {
    const client = api.createClient(acme)
    const hours = { ...NO_BUDGET, capMinutes: 600 }
    const fee = { ...NO_BUDGET, feeCents: 300_000, capMinutes: 600 }
    const make = (name: string) =>
      api.createProject({
        clientId: client.id,
        name,
        hourlyRateCents: null,
        billableByDefault: true,
        budget: hours,
      })
    // Switching with the choice ticked: the hours budget becomes the fee's budget.
    const kept = make('Kept')
    clock += 60_000
    api.updateProject(kept.id, { billingType: 'fixed', budget: fee, countEarlierTime: true })
    expect(api.listBudgets().filter((b) => b.projectId === kept.id)).toEqual([
      expect.objectContaining({ startsAt: 0, feeCents: 300_000 }),
    ])
    // Switched without it, then counted afterwards from the ⋯ menu.
    const later = make('Later')
    clock += 60_000
    api.updateProject(later.id, { billingType: 'fixed', budget: fee })
    expect(api.listBudgets().filter((b) => b.projectId === later.id)).toHaveLength(2)
    api.countEarlierTime(later.id)
    expect(api.listBudgets().filter((b) => b.projectId === later.id)).toEqual([
      expect.objectContaining({ startsAt: 0, feeCents: 300_000 }),
    ])
    // Nothing left to count.
    expect(toResult(() => api.countEarlierTime(later.id))).toMatchObject({
      ok: false,
      error: { code: 'invalid-budget' },
    })
  })

  it('carries money caps and fees over when a client’s currency changes', () => {
    const client = api.createClient(acme)
    api.createProject({
      clientId: client.id,
      name: 'One-off',
      hourlyRateCents: null,
      billableByDefault: true,
      billingType: 'fixed',
      budget: { ...NO_BUDGET, feeCents: 150_000 },
    })
    api.updateClient(client.id, { currency: 'JPY' })
    expect(api.listBudgets()[0]?.feeCents).toBe(1_500)
  })

  it('refuses a money budget when there is no rate', () => {
    const client = api.createClient({ ...acme, hourlyRateCents: null })
    const money = { ...NO_BUDGET, capCents: 500_000 }
    const fields = {
      clientId: client.id,
      name: 'P',
      hourlyRateCents: null,
      billableByDefault: true,
    }
    expect(toResult(() => api.createProject({ ...fields, budget: money }))).toMatchObject({
      ok: false,
      error: { code: 'invalid-budget' },
    })
    const project = api.createProject(fields)
    expect(toResult(() => api.updateProject(project.id, { budget: money }))).toMatchObject({
      ok: false,
      error: { code: 'invalid-budget' },
    })
    // With a project rate it's fine.
    api.updateProject(project.id, { hourlyRateCents: 9000, budget: money })
    expect(api.listBudgets()[0]?.capCents).toBe(500_000)
  })

  it('refuses a project for a missing client', () => {
    const result = toResult(() =>
      api.createProject({
        clientId: 'nope',
        name: 'X',
        hourlyRateCents: null,
        billableByDefault: true,
      }),
    )
    expect(result).toMatchObject({ ok: false, error: { code: 'not-found' } })
  })
})

describe('ordering', () => {
  const fields = { hourlyRateCents: null, billableByDefault: true }

  it('adds new clients and projects at the end, and moves them', () => {
    const zed = api.createClient({ ...acme, name: 'Zed' })
    const abe = api.createClient({ ...acme, name: 'Abe' })
    // Not alphabetical any more: creation order.
    expect(api.listClients().map((c) => c.name)).toEqual(['Zed', 'Abe'])
    api.moveClient(abe.id, zed.id)
    expect(api.listClients().map((c) => c.name)).toEqual(['Abe', 'Zed'])
    api.moveClient(abe.id, null)
    expect(api.listClients().map((c) => c.name)).toEqual(['Zed', 'Abe'])

    const one = api.createProject({ ...fields, clientId: zed.id, name: 'One' })
    const two = api.createProject({ ...fields, clientId: zed.id, name: 'Two' })
    api.createProject({ ...fields, clientId: abe.id, name: 'Elsewhere' })
    api.moveProject(two.id, one.id)
    expect(
      api
        .listProjects()
        .filter((p) => p.clientId === zed.id)
        .map((p) => p.name),
    ).toEqual(['Two', 'One'])
  })

  it("won't move a project next to another client's project", () => {
    const a = api.createClient(acme)
    const b = api.createClient(acme)
    const pa = api.createProject({ ...fields, clientId: a.id, name: 'A' })
    const pb = api.createProject({ ...fields, clientId: b.id, name: 'B' })
    expect(toResult(() => api.moveProject(pa.id, pb.id))).toMatchObject({
      ok: false,
      error: { code: 'not-found' },
    })
  })
})

describe('deleting', () => {
  const projectFields = { name: 'P', hourlyRateCents: null, billableByDefault: true }

  function setup() {
    const client = api.createClient(acme)
    const empty = api.createProject({ ...projectFields, clientId: client.id, name: 'Empty' })
    const used = api.createProject({ ...projectFields, clientId: client.id, name: 'Used' })
    applySessionChanges(db, start(null, used, { now: NOW, deviceId: 'dev-test' }))
    return { client, empty, used }
  }

  it('reports which projects have recorded time', () => {
    const { used } = setup()
    expect(api.listProjectIdsWithTime()).toEqual([used.id])
  })

  it('deletes a project with no recorded time', () => {
    const { empty, used } = setup()
    api.deleteProject(empty.id)
    expect(api.listProjects().map((p) => p.id)).toEqual([used.id])
  })

  it('deletes a project with recorded time, and its sessions (stopping its timer)', () => {
    const { used } = setup()
    api.deleteProject(used.id)
    expect(api.listProjects().map((p) => p.name)).toEqual(['Empty'])
    expect(api.listSessions({ start: 0, end: NOW + 1 })).toEqual([])
    expect(api.getTimerState()).toEqual({ running: null })
  })

  it('soft-deletes the budgets of a deleted project or client', () => {
    const { client, empty } = setup()
    const capped = { ...NO_BUDGET, capMinutes: 600 }
    api.updateProject(empty.id, { budget: capped })
    const other = api.createProject({
      ...projectFields,
      clientId: client.id,
      name: 'Other',
      budget: capped,
    })
    api.deleteProject(empty.id)
    const live = () => db.prepare('SELECT project_id FROM budgets WHERE deleted_at IS NULL').all()
    expect(live()).toEqual([{ project_id: other.id }])
    api.deleteClient(client.id)
    expect(live()).toEqual([])
  })

  it('refuses to delete a project with billed time', () => {
    const { used } = setup()
    db.exec(`UPDATE sessions SET billing_batch_id = 'b1'`)
    expect(toResult(() => api.deleteProject(used.id))).toMatchObject({
      ok: false,
      error: { code: 'has-billed-time' },
    })
    expect(api.listProjects()).toHaveLength(2)
  })

  it('refuses to delete a client when any of its projects has billed time', () => {
    const { client } = setup()
    db.exec(`UPDATE sessions SET billing_batch_id = 'b1'`)
    expect(toResult(() => api.deleteClient(client.id))).toMatchObject({
      ok: false,
      error: { code: 'has-billed-time' },
    })
    expect(api.listProjects()).toHaveLength(2)
    expect(api.listClients()).toHaveLength(1)
  })

  it('deletes a client with its projects and their sessions', () => {
    const { client } = setup()
    api.deleteClient(client.id)
    expect(api.listClients()).toEqual([])
    expect(api.listProjects()).toEqual([])
    expect(api.listSessions({ start: 0, end: NOW + 1 })).toEqual([])
  })
})

describe('timer', () => {
  const getSessionEnd = () =>
    (db.prepare('SELECT ended_at FROM sessions').get() as { ended_at: number }).ended_at

  const fields = { hourlyRateCents: null, billableByDefault: true }
  function setup() {
    const client = api.createClient(acme)
    const a = api.createProject({ ...fields, clientId: client.id, name: 'A' })
    const b = api.createProject({ ...fields, clientId: client.id, name: 'B' })
    return { client, a, b }
  }

  it('starts with no timer running', () => {
    expect(api.getTimerState()).toEqual({ running: null })
  })

  it('toggle starts, switches, and stops, notifying each time', () => {
    const { a, b } = setup()
    expect(api.toggleTimer(a.id).running).toMatchObject({ projectId: a.id, startedAt: NOW })

    clock = NOW + 30 * MIN
    expect(api.toggleTimer(b.id).running).toMatchObject({ projectId: b.id, startedAt: clock })

    clock = NOW + 45 * MIN
    expect(api.toggleTimer(b.id)).toEqual({ running: null })

    expect(timerEvents.map((e) => e.running?.projectId ?? null)).toEqual([a.id, b.id, null])
  })

  it('start does nothing (and sends no event) if the project is already running', () => {
    const { a } = setup()
    api.startTimer(a.id)
    const before = api.getTimerState()
    expect(api.startTimer(a.id)).toEqual(before)
    expect(timerEvents).toHaveLength(1)
  })

  it('stop at an earlier time', () => {
    const { a } = setup()
    api.startTimer(a.id)
    clock = NOW + 60 * MIN
    expect(api.stopTimerAt(NOW + 20 * MIN)).toEqual({ running: null })
    expect(toResult(() => api.stopTimerAt(NOW))).toMatchObject({
      ok: false,
      error: { code: 'not-running' },
    })
  })

  it('refuses to start archived projects or projects of archived clients', () => {
    const { client, a, b } = setup()
    api.updateProject(a.id, { archived: true })
    expect(toResult(() => api.toggleTimer(a.id))).toMatchObject({ error: { code: 'archived' } })
    api.updateClient(client.id, { archived: true })
    expect(toResult(() => api.startTimer(b.id))).toMatchObject({ error: { code: 'archived' } })
  })

  it('can still stop a project that was archived while running', () => {
    const { a } = setup()
    api.startTimer(a.id)
    api.updateProject(a.id, { archived: true })
    clock = NOW + 10 * MIN
    expect(api.toggleTimer(a.id)).toEqual({ running: null })
    expect(getSessionEnd()).toBe(NOW + 10 * MIN)
  })

  it('stopping with nothing running is a no-op', () => {
    expect(api.stopTimer()).toEqual({ running: null })
    expect(timerEvents).toEqual([])
  })
})

describe('untrusted input', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it.each([
    ['missing fields', [{ name: 'Acme' }]],
    ['wrong types', [{ ...acme, hourlyRateCents: '100' }]],
    ['unknown fields', [{ ...acme, deletedAt: 1 }]],
    ['no arguments', []],
  ])('rejects %s as invalid-input', (_label, args) => {
    expect(toResult(() => api.createClient(...args))).toEqual({
      ok: false,
      error: { code: 'invalid-input', message: 'Invalid request.' },
    })
  })

  it('cannot set protected fields through edits', () => {
    const { id } = api.createClient(acme)
    expect(toResult(() => api.updateClient(id, { deviceId: 'evil' }))).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    })
  })

  it('hides unexpected errors behind a generic message', () => {
    expect(
      toResult(() => {
        throw new Error('disk on fire')
      }),
    ).toEqual({ ok: false, error: { code: 'internal', message: 'Something went wrong.' } })
  })
})
