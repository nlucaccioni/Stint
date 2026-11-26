// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import { clientPatch, currencyChange, newClient, newProject, projectPatch } from '../src/catalog'
import { ctx, project, session } from './fixtures'

const now = 1_000

function code(fn: () => unknown): string | undefined {
  try {
    fn()
  } catch (e) {
    return (e as { code?: string }).code
  }
  return undefined
}

const clientInput = { name: '  Acme  ', color: '#3366CC', hourlyRateCents: 10_000, currency: 'USD' }
const projectInput = {
  clientId: 'c1',
  name: 'Website',
  hourlyRateCents: null,
  billableByDefault: true,
}

describe('newClient', () => {
  it('creates a normalized client with sync fields', () => {
    expect(newClient(clientInput, ctx(now), 'k')).toEqual({
      id: 'new-1',
      createdAt: now,
      updatedAt: now,
      deviceId: 'dev-A',
      deletedAt: null,
      name: 'Acme',
      sortKey: 'k',
      color: '#3366cc',
      hourlyRateCents: 10_000,
      currency: 'USD',
      archived: false,
    })
  })

  it.each([
    [{ name: '   ' }, 'invalid-name'],
    [{ name: 'x'.repeat(101) }, 'invalid-name'],
    [{ color: 'blue' }, 'invalid-color'],
    [{ color: '#fff' }, 'invalid-color'],
    [{ hourlyRateCents: -1 }, 'invalid-rate'],
    [{ hourlyRateCents: 1.5 }, 'invalid-rate'],
    [{ currency: 'usd' }, 'invalid-currency'],
    [{ currency: 'ZZZ' }, 'invalid-currency'],
  ])('rejects %j', (override, expected) => {
    expect(code(() => newClient({ ...clientInput, ...override }, ctx(now)))).toBe(expected)
  })

  it('allows no rate', () => {
    expect(
      newClient({ ...clientInput, hourlyRateCents: null }, ctx(now)).hourlyRateCents,
    ).toBeNull()
  })
})

describe('clientPatch', () => {
  it('validates and stamps only the fields given', () => {
    expect(clientPatch({ name: ' New ', archived: true }, ctx(now))).toEqual({
      name: 'New',
      archived: true,
      updatedAt: now,
      deviceId: 'dev-A',
    })
  })

  it('can clear the rate', () => {
    expect(clientPatch({ hourlyRateCents: null }, ctx(now))).toMatchObject({
      hourlyRateCents: null,
    })
  })

  it('rejects invalid fields', () => {
    expect(code(() => clientPatch({ color: 'red' }, ctx(now)))).toBe('invalid-color')
  })
})

describe('projects', () => {
  it('creates a project that inherits the client rate by default', () => {
    expect(newProject(projectInput, ctx(now))).toMatchObject({
      id: 'new-1',
      clientId: 'c1',
      name: 'Website',
      hourlyRateCents: null,
      billableByDefault: true,
      archived: false,
    })
  })

  it('validates an own rate', () => {
    expect(code(() => newProject({ ...projectInput, hourlyRateCents: -5 }, ctx(now)))).toBe(
      'invalid-rate',
    )
  })

  it('patches only the given fields', () => {
    expect(projectPatch({ billableByDefault: false }, ctx(now))).toEqual({
      billableByDefault: false,
      updatedAt: now,
      deviceId: 'dev-A',
    })
  })
})

describe('currencyChange', () => {
  const acme = { name: 'Acme', currency: 'USD' }
  const projects = [
    project({ id: 'p1', hourlyRateCents: 8_550 }),
    project({ id: 'p2', hourlyRateCents: null, budgetCents: 500_000 }),
    project({ id: 'p3' }),
  ]

  it('is refused while the client has billed time', () => {
    const billed = [session({ projectId: 'p1', billingBatchId: 'b1', billedRateCents: 8_550 })]
    expect(code(() => currencyChange(acme, 'EUR', projects, billed, ctx(now)))).toBe(
      'has-billed-time',
    )
  })

  it('ignores billed time on other clients and deleted sessions', () => {
    const sessions = [
      session({ projectId: 'other', billingBatchId: 'b1' }),
      session({ projectId: 'p1', billingBatchId: 'b2', deletedAt: 1 }),
    ]
    expect(currencyChange(acme, 'EUR', projects, sessions, ctx(now))).toEqual([])
  })

  it('changes nothing between currencies with the same minor units', () => {
    expect(currencyChange(acme, 'EUR', projects, [], ctx(now))).toEqual([])
  })

  it('keeps project rates and budgets as typed when the minor units differ', () => {
    expect(currencyChange(acme, 'JPY', projects, [], ctx(now))).toEqual([
      { id: 'p1', patch: { hourlyRateCents: 86, updatedAt: now, deviceId: 'dev-A' } },
      { id: 'p2', patch: { budgetCents: 5_000, updatedAt: now, deviceId: 'dev-A' } },
    ])
    const yen = { name: 'Acme', currency: 'JPY' }
    expect(
      currencyChange(yen, 'USD', [project({ id: 'p', hourlyRateCents: 9_000 })], [], ctx(now)),
    ).toEqual([{ id: 'p', patch: { hourlyRateCents: 900_000, updatedAt: now, deviceId: 'dev-A' } }])
  })

  it('rejects an unknown currency', () => {
    expect(code(() => currencyChange(acme, 'XXQ', projects, [], ctx(now)))).toBe('invalid-currency')
  })
})
