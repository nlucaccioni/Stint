// SPDX-License-Identifier: GPL-3.0-or-later
// Budget text shared by the project row's budget bar, Budget History and the
// budget fields (project form, Restart Budget).
import {
  formatHoursMinutes,
  formatMoney,
  toHoursInput,
  toMoneyInput,
  type BudgetCap,
  type BudgetTerms,
  type Overage,
} from '@stint/core'

/** "20hr" or "$4,000.00". */
export function capText(cap: BudgetCap, currency: string): string {
  return cap.unit === 'minutes'
    ? `${toHoursInput(cap.amount)}hr`
    : formatMoney(cap.amount, currency)
}

/** "1:30 · $150.00": retainer overage time and amount. */
export function overageText(overage: Overage, currency: string): string {
  const amount = overage.cents === null ? 'No rate' : formatMoney(overage.cents, currency)
  return `${formatHoursMinutes(overage.ms)} · ${amount}`
}

/** A cap as typed into a budget field: "20" hours or "4000.00"; empty without one. */
export function capInput(terms: BudgetTerms | null, currency: string): string {
  if (terms?.capMinutes != null) return toHoursInput(terms.capMinutes)
  if (terms?.capCents != null) return toMoneyInput(terms.capCents, currency)
  return ''
}
