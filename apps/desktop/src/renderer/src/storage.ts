// SPDX-License-Identifier: GPL-3.0-or-later
// Per-device view preferences (collapsed client cards, the Totals filter) live in
// this window's localStorage rather than the database. Storage can be missing or
// hold anything, so reads fall back and writes may silently not stick.

/** The value stored under key, run through parse; null if missing or unreadable. */
export function loadStored<T>(key: string, parse: (value: unknown) => T | null): T | null {
  try {
    return parse(JSON.parse(localStorage.getItem(key) ?? 'null'))
  } catch {
    return null
  }
}

export function saveStored(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Storage unavailable: it just won't be remembered.
  }
}
