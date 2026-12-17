// SPDX-License-Identifier: GPL-3.0-or-later

export type StintErrorCode =
  | 'end-before-start'
  | 'in-future'
  | 'session-locked'
  | 'session-deleted'
  | 'not-running'
  | 'session-running'
  | 'split-out-of-range'
  | 'stop-out-of-range'
  | 'invalid-name'
  | 'invalid-color'
  | 'invalid-rate'
  | 'invalid-budget'
  | 'invalid-currency'
  | 'invalid-amount'
  | 'not-found'
  | 'has-billed-time'
  | 'archived'
  | 'invalid-preference'
  | 'not-available'
  | 'batch-empty'
  | 'batch-paid'
  | 'not-eligible'
  | 'not-locked'
  | 'billed-later'
  | 'backup-failed'
  | 'not-a-backup'
  | 'backup-too-new'
  | 'no-backup'

/** An action was rejected by a business rule. `code` is stable; `message` is for humans. */
export class StintError extends Error {
  constructor(
    readonly code: StintErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'StintError'
  }
}
