// SPDX-License-Identifier: GPL-3.0-or-later
import { renameSync, writeFileSync } from 'node:fs'

/**
 * Save a value as a JSON file. It goes to a temporary file first and is renamed
 * into place, so a crash mid-write can't leave a half-written file and a reader
 * never sees one. `mode`: file permissions (macOS).
 */
export function writeJsonFile(path: string, value: unknown, mode?: number): void {
  const temp = `${path}.tmp`
  writeFileSync(temp, JSON.stringify(value, null, 2), { mode })
  renameSync(temp, path)
}
