// SPDX-License-Identifier: GPL-3.0-or-later
/** What to show the user for something thrown (which can be anything, not just an Error). */
export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
