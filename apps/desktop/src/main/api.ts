// SPDX-License-Identifier: GPL-3.0-or-later
// Implementations of every StintApi method, grouped by area in ./api. Arguments
// arrive from the renderer, so they're treated as untrusted: zod checks their shape
// first, then core checks the business rules. These are plain functions (no
// Electron), so they can be tested directly against an in-memory database.
import { billingHandlers } from './api/billing'
import { catalogHandlers } from './api/catalog'
import { createContext, type ApiDeps, type ApiHandlers } from './api/context'
import { settingsHandlers } from './api/settings'
import { timeHandlers } from './api/time'
import { windowsHandlers } from './api/windows'

export type { ApiHandlers }

export function createApiHandlers(deps: ApiDeps): ApiHandlers {
  const context = createContext(deps)
  return {
    ...catalogHandlers(context),
    ...timeHandlers(context),
    ...billingHandlers(context),
    ...settingsHandlers(context),
    ...windowsHandlers(context),
  }
}
