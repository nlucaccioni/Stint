// SPDX-License-Identifier: GPL-3.0-or-later
// When Stint was last known to be running on this machine. Written once a minute,
// so a timer that Stint didn't get to stop (a crash, power loss, or the OS ending
// it during shutdown) can be ended close to when Stint actually went away
// (SPEC.md §6). Device-local, like device.json: it never syncs.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeJsonFile } from './json-file'

const FILE = 'heartbeat.json'

/** How often the heartbeat is written, so at most this much time is lost. */
export const HEARTBEAT_MS = 60_000

/** The last heartbeat, or null if there's none (first launch) or it's unreadable. */
export function readHeartbeat(dir: string): number | null {
  try {
    const { at } = JSON.parse(readFileSync(join(dir, FILE), 'utf8')) as { at?: unknown }
    return typeof at === 'number' && Number.isFinite(at) ? at : null
  } catch {
    return null
  }
}

/**
 * Record that Stint is running now. Never throws: on Windows, antivirus or a
 * backup tool can briefly lock the file, and a missed beat only means a timer
 * cut short by a crash may end up to a minute early. Returns whether it worked.
 */
export function writeHeartbeat(dir: string, at: number): boolean {
  try {
    writeJsonFile(join(dir, FILE), { at })
    return true
  } catch (error) {
    console.warn('[heartbeat] write failed; will try again next minute', error)
    return false
  }
}
