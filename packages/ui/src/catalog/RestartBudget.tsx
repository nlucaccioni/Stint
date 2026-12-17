// SPDX-License-Identifier: GPL-3.0-or-later
// Restart Budget, from a project's ⋯ menu (SPEC.md §6 "History"): a one-off budget
// starts again from 0 today, with the same cap (and fee) or new ones. Tracked time
// isn't deleted; the previous budget stays in Budget History.
import { useState, type FormEvent } from 'react'
import {
  parseHours,
  parseMoney,
  toHoursInput,
  toMoneyInput,
  type Budget,
  type BudgetTerms,
  type Client,
  type Project,
} from '@stint/core'
import { Button } from '../components/Button'
import { Dialog } from '../components/Dialog'
import { Field } from '../components/Field'
import styles from './Form.module.css'
import { useSubmit } from './useSubmit'

export interface RestartBudgetProps {
  client: Client
  project: Project
  /** The one-off budget being restarted; its terms fill the fields. */
  budget: Budget
  onRestart: (terms: BudgetTerms) => Promise<unknown>
  onClose: () => void
}

export function RestartBudget({ client, project, budget, onRestart, onClose }: RestartBudgetProps) {
  const fixed = project.billingType === 'fixed'
  const money = !fixed && budget.capCents !== null
  const [cap, setCap] = useState(
    budget.capMinutes !== null
      ? toHoursInput(budget.capMinutes)
      : budget.capCents !== null
        ? toMoneyInput(budget.capCents, client.currency)
        : '',
  )
  const [fee, setFee] = useState(
    budget.feeCents !== null ? toMoneyInput(budget.feeCents, client.currency) : '',
  )
  const { saving, error, run } = useSubmit()
  // Only the terms go to the API (it refuses a record's other fields).
  const kept = {
    period: budget.period,
    resetDay: budget.resetDay,
    overage: budget.overage,
    feeCents: budget.feeCents,
  }

  function terms(): BudgetTerms {
    if (fixed) {
      const feeCents = parseMoney(fee, client.currency)
      if (feeCents === null) throw new Error('Enter the fee.')
      return { ...kept, capMinutes: parseHours(cap), capCents: null, feeCents }
    }
    const amount = money ? parseMoney(cap, client.currency) : parseHours(cap)
    if (amount === null) throw new Error('Enter the budget.')
    return {
      ...kept,
      capMinutes: money ? null : amount,
      capCents: money ? amount : null,
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    void run(async () => {
      await onRestart(terms())
      onClose()
    })
  }

  return (
    <Dialog title="Restart Budget?" onClose={onClose}>
      <form className={styles.form} onSubmit={submit}>
        <p className={styles.note}>
          The budget bar starts again from 0 today. Your tracked time isn’t deleted, and the
          previous budget stays in Budget History.
        </p>
        <div className={styles.row}>
          {fixed && (
            <div className={styles.grow}>
              <Field label={`Fee (${client.currency})`}>
                <input
                  value={fee}
                  onChange={(e) => setFee(e.target.value)}
                  inputMode="decimal"
                  required
                />
              </Field>
            </div>
          )}
          <div className={styles.grow}>
            <Field
              label={fixed ? 'Included Hours' : money ? `Budget (${client.currency})` : 'Hours'}
            >
              <input
                value={cap}
                onChange={(e) => setCap(e.target.value)}
                inputMode="decimal"
                placeholder={fixed ? 'Optional' : undefined}
                required={!fixed}
                autoFocus
              />
            </Field>
          </div>
        </div>
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        <div className={styles.actions}>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={saving}>
            Restart Budget
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
