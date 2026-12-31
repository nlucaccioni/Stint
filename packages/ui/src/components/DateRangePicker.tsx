// SPDX-License-Identifier: GPL-3.0-or-later
// The row of date range chips on the Time and Totals tabs, and the From – To dates
// that slide open under it for Custom. Each tab says which chips it has and what
// they select (Time counts periods, so its arrows can step; Totals names ranges).
import type { ReactNode } from 'react'
import { DateInput } from './DateInput'
import styles from './DateRangePicker.module.css'

export interface RangeChip {
  label: string
  chosen: boolean
  onChoose: () => void
}

/** Inclusive local dates, "2026-03-01" to "2026-03-31". */
export interface CustomDates {
  kind: 'custom'
  from: string
  to: string
}

export interface DateRangePickerProps {
  /** The chips before Custom, which is always last. */
  chips: readonly RangeChip[]
  customChosen: boolean
  /** The dates in the From and To fields. While Custom isn't chosen, where it would start. */
  from: string
  to: string
  onCustom: (dates: CustomDates) => void
  /** At the end of the chips' row, e.g. the Time tab's arrows. */
  children?: ReactNode
}

export function DateRangePicker(props: DateRangePickerProps) {
  const { customChosen, from, to, onCustom } = props
  const chips = [
    ...props.chips,
    {
      label: 'Custom',
      chosen: customChosen,
      onChoose: () => onCustom({ kind: 'custom', from, to }),
    },
  ]
  return (
    <div className={styles.picker}>
      <div className={styles.row}>
        <div className={styles.chips} role="group" aria-label="Date Range">
          {chips.map((chip) => (
            <button
              key={chip.label}
              type="button"
              className={styles.chip}
              aria-pressed={chip.chosen}
              onClick={chip.onChoose}
            >
              {chip.label}
            </button>
          ))}
        </div>
        {props.children}
      </div>
      {/* Always in the page so it can slide open (and push the content down) when
          Custom is chosen; inert while closed so it can't be tabbed into. */}
      <div className={styles.reveal} data-open={customChosen || undefined} inert={!customChosen}>
        <div className={styles.revealInner}>
          <div className={styles.dates}>
            <DateInput
              aria-label="From"
              value={from}
              onChange={(next) => onCustom({ kind: 'custom', from: next, to })}
            />
            <span aria-hidden>–</span>
            <DateInput
              aria-label="To"
              value={to}
              onChange={(next) => onCustom({ kind: 'custom', from, to: next })}
            />
          </div>
        </div>
      </div>
    </div>
  )
}
