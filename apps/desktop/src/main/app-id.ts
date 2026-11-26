// SPDX-License-Identifier: GPL-3.0-or-later
// Windows app IDs (AppUserModelID). Windows groups taskbar buttons and sends
// notifications by this ID, and takes the taskbar icon from a Start menu shortcut
// with the same ID. The installer writes that shortcut with electron-builder.yml's
// appId, so the release ID must match it (app-id.test.ts checks).

export const APP_ID = 'com.nlucaccioni.stint'

/**
 * The ID a run of Stint uses. Dev runs get their own, so a shortcut to the dev
 * Electron can't lend its icon to the installed app; each dev data folder gets
 * its own too, so the usual dev copy and the demo copy get separate taskbar buttons.
 */
export function appUserModelId(isPackaged: boolean, devDataFolder: string): string {
  if (isPackaged) return APP_ID
  const slug = devDataFolder
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
  return `${APP_ID}.${slug || 'dev'}`
}
