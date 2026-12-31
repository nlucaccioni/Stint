// SPDX-License-Identifier: GPL-3.0-or-later

/** The computer's time zone (IANA name), read fresh so a change needs no restart. */
export function currentTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}
