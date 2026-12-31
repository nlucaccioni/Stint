// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it } from 'vitest'
import { defaultPreferences } from '@stint/core'
import { defaultHotkeys } from '../shared/hotkeys'
import { insertClient, updateClient } from './db/clients'
import type { Db } from './db/connection'
import { setPreferences } from './db/preferences'
import { insertProject, updateProject } from './db/projects'
import { acme, seeded, site, T0, HOUR } from './db/test-fixtures'
import { trayModel } from './tray-model'

const bindings = defaultHotkeys('win32')
let db: Db

beforeEach(() => {
  // Website (p1) of Acme (c1) is running.
  db = seeded(':memory:')
  insertClient(db, { ...acme, id: 'c2', name: 'Old', archived: true })
  insertProject(db, { ...site, id: 'p2', clientId: 'c2', name: 'Brochure' })
  insertProject(db, { ...site, id: 'p3', name: 'Deleted', deletedAt: T0 })
  const favorites = [...defaultPreferences.favorites]
  favorites.splice(0, 5, 'p1', null, 'p2', 'p3', 'missing')
  setPreferences(db, { favorites }, { now: T0, deviceId: 'dev' })
})

describe('trayModel', () => {
  it('names the running project and client as they are now', () => {
    const startedAt = T0 + 2 * HOUR
    expect(trayModel(db, bindings).running).toEqual({
      projectName: 'Website',
      clientName: 'Acme',
      startedAt,
    })
    updateProject(db, 'p1', { name: 'Site' })
    updateClient(db, 'c1', { name: 'Acme Co' })
    expect(trayModel(db, bindings).running).toEqual({
      projectName: 'Site',
      clientName: 'Acme Co',
      startedAt,
    })
  })

  it('lists filled favorite slots, with archived ones disabled and deleted ones left out', () => {
    expect(trayModel(db, bindings).favorites).toEqual([
      {
        slot: 1,
        projectId: 'p1',
        label: 'Website · Acme',
        running: true,
        enabled: true,
        accelerator: bindings.favorite1,
      },
      {
        slot: 3,
        projectId: 'p2',
        label: 'Brochure · Old',
        running: false,
        enabled: false,
        accelerator: bindings.favorite3,
      },
    ])
  })
})
