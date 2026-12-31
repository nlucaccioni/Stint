// SPDX-License-Identifier: GPL-3.0-or-later
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { writeJsonFile } from './json-file'

let dir: string
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'stint-json-'))))
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('replaces the file and leaves no temporary file behind', () => {
  const path = join(dir, 'a.json')
  writeJsonFile(path, { at: 1 })
  writeJsonFile(path, { at: 2 })
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ at: 2 })
  expect(readdirSync(dir)).toEqual(['a.json'])
})

// Windows has no such permissions; AppData is private to the user there.
it.skipIf(process.platform === 'win32')('applies the permissions asked for', () => {
  const path = join(dir, 'secret.json')
  writeJsonFile(path, {}, 0o600)
  expect(statSync(path).mode & 0o777).toBe(0o600)
})
