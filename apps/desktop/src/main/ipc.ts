// SPDX-License-Identifier: GPL-3.0-or-later
// Connects each API handler to its IPC channel.
import { ipcMain } from 'electron'
import { apiMethods, channel } from '../shared/api'
import type { ApiHandlers } from './api'
import { isAppPage } from './app-page'
import { toResultAsync } from './result'
import { rendererPageUrl } from './windows'

export function registerIpc(handlers: ApiHandlers): void {
  const page = rendererPageUrl()
  for (const method of apiMethods) {
    ipcMain.handle(channel(method), (event, ...args: unknown[]) => {
      // Only Stint's own page may call the API (see app-page.ts).
      const url = event.senderFrame?.url ?? ''
      if (!isAppPage(url, page, process.platform)) {
        console.error(`[ipc] refused ${method} from ${url || 'an unknown page'}`)
        return { ok: false, error: { code: 'not-allowed', message: 'Not allowed.' } }
      }
      return toResultAsync<unknown>(() => handlers[method](...args))
    })
  }
}
