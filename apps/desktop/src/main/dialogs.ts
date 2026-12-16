// SPDX-License-Identifier: GPL-3.0-or-later
// Native Save and Open dialogs, attached to the main window when it's open.
import {
  dialog,
  type BrowserWindow,
  type OpenDialogOptions,
  type SaveDialogOptions,
} from 'electron'

/** The path the user chose to save to, or null if they cancelled. */
export async function askSavePath(
  window: BrowserWindow | null,
  options: SaveDialogOptions,
): Promise<string | null> {
  const result = window
    ? await dialog.showSaveDialog(window, options)
    : await dialog.showSaveDialog(options)
  return result.canceled || !result.filePath ? null : result.filePath
}

/** The file the user chose to open, or null if they cancelled. */
export async function askOpenPath(
  window: BrowserWindow | null,
  options: OpenDialogOptions,
): Promise<string | null> {
  const result = window
    ? await dialog.showOpenDialog(window, options)
    : await dialog.showOpenDialog(options)
  return result.canceled ? null : (result.filePaths[0] ?? null)
}
