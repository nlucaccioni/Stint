// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { APP_ID, appUserModelId } from './app-id'

describe('appUserModelId', () => {
  it('matches the appId the installer gives its shortcuts', () => {
    const config = readFileSync(join(__dirname, '../../electron-builder.yml'), 'utf8')
    expect(config).toMatch(new RegExp(`^appId: ${APP_ID.replace(/\./g, '\\.')}$`, 'm'))
  })

  it('uses the release ID only for installed builds', () => {
    expect(appUserModelId(true, 'Stint Dev')).toBe(APP_ID)
  })

  it('gives each dev data folder its own ID', () => {
    expect(appUserModelId(false, 'Stint Dev')).toBe(`${APP_ID}.stint-dev`)
    expect(appUserModelId(false, 'Stint Demo')).toBe(`${APP_ID}.stint-demo`)
    expect(appUserModelId(false, '!!!')).toBe(`${APP_ID}.dev`)
  })
})
